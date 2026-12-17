import { ANALYSIS_LIMITS, T3, THRESHOLDS, clamp, toDb } from '../config.js';

const NEAR_FULL_SCALE_AMP = THRESHOLDS.nearFullScaleAmp;
const LUFS_OFFSET = -0.691;
const FFT_SIZE = 2048;
const STFT_HOP = 512;
const STFT_MAX_FRAMES = 1200;

// Precomputed reusable tables for FFT_SIZE = 2048 (zero per-frame trig/allocation overhead)
const HANN_WINDOW = new Float32Array(FFT_SIZE);
let HANN_SUM = 0;
for (let i = 0; i < FFT_SIZE; i++) {
  const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  HANN_WINDOW[i] = w;
  HANN_SUM += w;
}
const HANN_NORM_DENOM = (HANN_SUM * HANN_SUM) / 4 + 1e-24;

const BIT_REV = new Uint16Array(FFT_SIZE);
for (let i = 1, j = 0; i < FFT_SIZE; i++) {
  let bit = FFT_SIZE >> 1;
  for (; j & bit; bit >>= 1) j ^= bit;
  j ^= bit;
  BIT_REV[i] = j;
}

const TWIDDLE_COS = new Float64Array(FFT_SIZE / 2);
const TWIDDLE_SIN = new Float64Array(FFT_SIZE / 2);
for (let k = 0; k < FFT_SIZE / 2; k++) {
  const ang = (-2 * Math.PI * k) / FFT_SIZE;
  TWIDDLE_COS[k] = Math.cos(ang);
  TWIDDLE_SIN[k] = Math.sin(ang);
}

const avg = arr => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
const pctile = (sorted, p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)))];

// Two-stage BS.1770 K-weighting biquad coefficients for arbitrary sample rates
export function kwCoeffs(sr) {
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Vh = Math.pow(10, G / 20);
  const K1 = Math.tan((Math.PI * f0) / sr);
  const D1 = 1 + Math.SQRT2 * K1 + K1 * K1;
  const hs = {
    b0: (Vh + Math.sqrt(2 * Vh) * K1 + K1 * K1) / D1,
    b1: (2 * (K1 * K1 - Vh)) / D1,
    b2: (Vh - Math.sqrt(2 * Vh) * K1 + K1 * K1) / D1,
    a1: (2 * (K1 * K1 - 1)) / D1,
    a2: (1 - Math.SQRT2 * K1 + K1 * K1) / D1
  };
  const f1 = 38.13547087602444;
  const Q = 0.5003270373238773;
  const K2 = Math.tan((Math.PI * f1) / sr);
  const D2 = 1 + K2 / Q + K2 * K2;
  const hp = {
    b0: 1 / D2,
    b1: -2 / D2,
    b2: 1 / D2,
    a1: (2 * (K2 * K2 - 1)) / D2,
    a2: (1 - K2 / Q + K2 * K2) / D2
  };
  return { hs, hp };
}

/**
 * Optimized Estimated Integrated Loudness (BS.1770 / EBU R128 gating concept).
 * - Fused dual-biquad streaming per channel (zero full-buffer cloning).
 * - 100ms sub-block energy accumulation + 4-sub-block sliding sum (4x faster than 75% overlap rescanning).
 */
export function integratedLoudness(channels, sr) {
  const len = channels[0]?.length || 0;
  if (len === 0 || !channels.length) return -70;

  const { hs, hp } = kwCoeffs(sr);
  const hopSize = Math.max(1, Math.round(0.1 * sr)); // 100ms
  const blockSize = Math.round(0.4 * sr); // 400ms

  // Short audio (< 400ms): keep exact LUFS calibration continuity with the first 400ms block.
  if (len < blockSize) {
    let ms = 0;
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      let u1 = 0, u2 = 0, v1 = 0, v2 = 0;
      for (let i = 0; i < len; i++) {
        const x0 = ch[i];
        const y0 = hs.b0 * x0 + hs.b1 * x1 + hs.b2 * x2 - hs.a1 * y1 - hs.a2 * y2;
        x2 = x1; x1 = x0; y2 = y1; y1 = y0;
        const v0 = hp.b0 * y0 + hp.b1 * u1 + hp.b2 * u2 - hp.a1 * v1 - hp.a2 * v2;
        u2 = u1; u1 = y0; v2 = v1; v1 = v0;
        ms += v0 * v0;
      }
    }
    return LUFS_OFFSET + 10 * Math.log10(Math.max(ms / Math.max(len, 1), 1e-12));
  }

  // Exact 4x100ms sub-block accumulation when blockSize === 4 * hopSize (true for 44.1k, 48k, 96k, etc.)
  const numSubBlocks = Math.floor(len / hopSize);
  const subEnergy = new Float64Array(numSubBlocks);

  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    let u1 = 0, u2 = 0, v1 = 0, v2 = 0;
    for (let sb = 0; sb < numSubBlocks; sb++) {
      const start = sb * hopSize;
      const end = start + hopSize;
      let sumSq = 0;
      for (let i = start; i < end; i++) {
        const x0 = ch[i];
        const y0 = hs.b0 * x0 + hs.b1 * x1 + hs.b2 * x2 - hs.a1 * y1 - hs.a2 * y2;
        x2 = x1; x1 = x0; y2 = y1; y1 = y0;
        const v0 = hp.b0 * y0 + hp.b1 * u1 + hp.b2 * u2 - hp.a1 * v1 - hp.a2 * v2;
        u2 = u1; u1 = y0; v2 = v1; v1 = v0;
        sumSq += v0 * v0;
      }
      subEnergy[sb] += sumSq;
    }
  }

  const effectiveBlockSamples = hopSize * 4;
  const numBlocks = numSubBlocks - 3;
  const blockMs = new Float64Array(numBlocks);
  const blockLufs = new Float64Array(numBlocks);

  let running = subEnergy[0] + subEnergy[1] + subEnergy[2] + subEnergy[3];
  for (let b = 0; b < numBlocks; b++) {
    if (b > 0) running += subEnergy[b + 3] - subEnergy[b - 1];
    const ms = running / effectiveBlockSamples;
    blockMs[b] = ms;
    blockLufs[b] = LUFS_OFFSET + 10 * Math.log10(Math.max(ms, 1e-12));
  }

  // Stage 1: Absolute gate (> -70 LUFS)
  let absSum = 0;
  let absCount = 0;
  for (let b = 0; b < numBlocks; b++) {
    if (blockLufs[b] > -70) {
      absSum += blockMs[b];
      absCount++;
    }
  }
  if (absCount === 0) return -70;
  const loudAbs = LUFS_OFFSET + 10 * Math.log10(Math.max(absSum / absCount, 1e-12));

  // Stage 2: Relative gate (> loudAbs - 10 LU)
  const relThreshold = loudAbs - 10;
  let relSum = 0;
  let relCount = 0;
  for (let b = 0; b < numBlocks; b++) {
    if (blockLufs[b] > -70 && blockLufs[b] > relThreshold) {
      relSum += blockMs[b];
      relCount++;
    }
  }
  if (relCount === 0) return loudAbs;
  return LUFS_OFFSET + 10 * Math.log10(Math.max(relSum / relCount, 1e-12));
}

/**
 * Pruned 4x Catmull-Rom Estimated True Peak.
 * Catmull-Rom L1 weight bound is 1.25 (at t=0.5), so any 4-sample neighborhood whose max
 * magnitude is <= currentMax * 0.75 cannot mathematically exceed currentMax.
 * Produces exact bit-identical results to unpruned 4x Catmull-Rom while skipping >95% of samples.
 */
export function truePeak(channel) {
  const n = channel.length;
  let mx = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(channel[i]);
    if (a > mx) mx = a;
  }
  if (n < 2 || mx === 0) return toDb(mx);

  const pruneFactor = 0.75; // Strictly below mathematical 1 / 1.25 = 0.80 bound
  let threshold = mx * pruneFactor;
  for (let i = 0; i < n - 1; i++) {
    const p0 = channel[i > 0 ? i - 1 : i];
    const p1 = channel[i];
    const p2 = channel[i + 1];
    const p3 = channel[i + 2 < n ? i + 2 : i + 1];
    const localMax = Math.max(Math.abs(p0), Math.abs(p1), Math.abs(p2), Math.abs(p3));
    if (localMax <= threshold) continue;

    // Evaluate Catmull-Rom at t = 0.25, 0.5, 0.75
    const a0 = 2 * p1;
    const a1 = -p0 + p2;
    const a2 = 2 * p0 - 5 * p1 + 4 * p2 - p3;
    const a3 = -p0 + 3 * p1 - 3 * p2 + p3;

    const v1 = Math.abs(0.5 * (a0 + a1 * 0.25 + a2 * 0.0625 + a3 * 0.015625));
    const v2 = Math.abs(0.5 * (a0 + a1 * 0.5 + a2 * 0.25 + a3 * 0.125));
    const v3 = Math.abs(0.5 * (a0 + a1 * 0.75 + a2 * 0.5625 + a3 * 0.421875));
    const cand = Math.max(v1, v2, v3);
    if (cand > mx) {
      mx = cand;
      threshold = mx * pruneFactor;
    }
  }
  return toDb(mx);
}

export function downmixToMono(channels, len) {
  const mono = new Float32Array(len);
  const ch = channels.length;
  if (!ch || !len) return mono;
  if (ch === 1) {
    mono.set(channels[0].subarray(0, len));
    return mono;
  }
  const inv = 1 / ch;
  for (let c = 0; c < ch; c++) {
    const src = channels[c];
    for (let i = 0; i < len; i++) mono[i] += src[i] * inv;
  }
  return mono;
}

function fft2048(re, im) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const stride = FFT_SIZE / len;
    for (let i = 0; i < FFT_SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const tw = k * stride;
        const wr = TWIDDLE_COS[tw];
        const wi = TWIDDLE_SIN[tw];
        const idx1 = i + k;
        const idx2 = idx1 + half;
        const vr = re[idx2] * wr - im[idx2] * wi;
        const vi = re[idx2] * wi + im[idx2] * wr;
        re[idx2] = re[idx1] - vr;
        im[idx2] = im[idx1] - vi;
        re[idx1] += vr;
        im[idx1] += vi;
      }
    }
  }
}

export function stftSpectrum(mono, sr) {
  const totalFr = mono.length >= FFT_SIZE ? Math.floor((mono.length - FFT_SIZE) / STFT_HOP) + 1 : 0;
  if (totalFr === 0) {
    return {
      ratio: Array.from({ length: T3.length }, () => 0),
      energy: Array.from({ length: T3.length }, () => 0),
      pSib: -96,
      sfm8k: 1
    };
  }

  const step = Math.max(1, Math.floor(totalFr / STFT_MAX_FRAMES));
  const half = FFT_SIZE / 2;
  const ap = new Float64Array(half);
  const sibPeak = new Float64Array(half);
  // Single reusable FFT work buffer pair (zero heap allocations inside frame loop)
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);

  let cnt = 0;
  for (let fr = 0; fr < totalFr; fr += step) {
    const s = fr * STFT_HOP;
    if (s + FFT_SIZE > mono.length) break;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = mono[s + i] * HANN_WINDOW[i];
      im[i] = 0;
    }
    fft2048(re, im);
    for (let k = 0; k < half; k++) {
      const pow = re[k] * re[k] + im[k] * im[k];
      ap[k] += pow;
      if (pow > sibPeak[k]) sibPeak[k] = pow;
    }
    cnt++;
  }

  // Guarantee the final complete frame is always included even when step > 1
  const lastFr = totalFr - 1;
  if (lastFr % step !== 0) {
    const s = lastFr * STFT_HOP;
    if (s + FFT_SIZE <= mono.length) {
      for (let i = 0; i < FFT_SIZE; i++) {
        re[i] = mono[s + i] * HANN_WINDOW[i];
        im[i] = 0;
      }
      fft2048(re, im);
      for (let k = 0; k < half; k++) {
        const pow = re[k] * re[k] + im[k] * im[k];
        ap[k] += pow;
        if (pow > sibPeak[k]) sibPeak[k] = pow;
      }
      cnt++;
    }
  }

  for (let k = 0; k < half; k++) ap[k] /= cnt;

  const bHz = sr / FFT_SIZE;
  const f2 = Math.pow(2, 1 / 6);
  const energy = T3.map(fc => {
    const lo = Math.max(0, Math.floor(fc / f2 / bHz));
    const hi = Math.min(half - 1, Math.ceil((fc * f2) / bHz));
    let s = 0;
    for (let k = lo; k <= hi; k++) s += ap[k];
    return s;
  });
  const tot = energy.reduce((s, v) => s + v, 0) || 1e-12;
  const ratio = energy.map(e => e / tot);

  const sibLo = Math.floor(5000 / bHz);
  const sibHi = Math.min(half - 1, Math.ceil(8000 / bHz));
  let sibMaxP = 1e-24;
  for (let k = sibLo; k <= sibHi; k++) if (sibPeak[k] > sibMaxP) sibMaxP = sibPeak[k];
  const pSib = 10 * Math.log10(sibMaxP / HANN_NORM_DENOM);

  const airLo = Math.floor(8000 / bHz);
  const airHi = Math.min(half - 1, Math.ceil(16000 / bHz));
  let airSum = 0;
  let airLogSum = 0;
  let airCnt = 0;
  for (let k = airLo; k <= airHi; k++) {
    const v = ap[k] + 1e-24;
    airSum += v;
    airLogSum += Math.log(v);
    airCnt++;
  }
  const sfm8k = airCnt > 0 ? Math.exp(airLogSum / airCnt) / (airSum / airCnt) : 1;

  return { ratio, energy, pSib, sfm8k };
}

export function computeWaveformPeaks(mono, channels, bins = ANALYSIS_LIMITS.waveformBins) {
  const len = mono.length;
  const safeBins = Math.max(64, Math.min(bins, Math.max(64, len)));
  const min = new Float32Array(safeBins);
  const max = new Float32Array(safeBins);
  const nearPeak = new Uint8Array(safeBins);
  if (len === 0) return { min, max, nearPeak, bins: safeBins };

  const chCount = channels.length;
  const spp = len / safeBins;
  for (let b = 0; b < safeBins; b++) {
    const s0 = Math.floor(b * spp);
    const s1 = Math.max(s0 + 1, Math.min(len, Math.ceil((b + 1) * spp)));
    let lo = 0;
    let hi = 0;
    let hot = 0;
    for (let i = s0; i < s1; i++) {
      const mv = mono[i];
      if (mv < lo) lo = mv;
      if (mv > hi) hi = mv;
      if (!hot) {
        for (let c = 0; c < chCount; c++) {
          if (Math.abs(channels[c][i]) >= NEAR_FULL_SCALE_AMP) {
            hot = 1;
            break;
          }
        }
      }
    }
    min[b] = lo;
    max[b] = hi;
    nearPeak[b] = hot;
  }
  return { min, max, nearPeak, bins: safeBins };
}

/**
 * Main acoustic analyzer.
 * Accepts either an AudioBuffer-like object or `{ channels, sampleRate, duration }`.
 */
export function analyzeAudio(input, onProgress) {
  const report = (stage, progress) => {
    if (typeof onProgress === 'function') onProgress(stage, progress);
  };

  let channels;
  let sr;
  let len;
  let dur;
  if (Array.isArray(input.channels)) {
    channels = input.channels;
    sr = input.sampleRate;
    len = channels[0]?.length || 0;
    dur = input.duration ?? (sr > 0 ? len / sr : 0);
  } else {
    sr = input.sampleRate;
    len = input.length;
    dur = input.duration ?? (sr > 0 ? len / sr : 0);
    channels = Array.from({ length: input.numberOfChannels }, (_, c) => input.getChannelData(c));
  }
  const ch = channels.length;

  report('計算電平、峰值與 DC 偏移…', 0.12);
  const mono = downmixToMono(channels, len);

  let smpPk = 0;
  let nearPeakCount = 0;
  let dcOffset = 0;
  const dcSums = new Float64Array(ch);
  for (let i = 0; i < len; i++) {
    let frameNearPeak = false;
    for (let c = 0; c < ch; c++) {
      const sample = channels[c][i];
      const a = Math.abs(sample);
      if (a > smpPk) smpPk = a;
      if (a >= NEAR_FULL_SCALE_AMP) frameNearPeak = true;
      dcSums[c] += sample;
    }
    if (frameNearPeak) nearPeakCount++;
  }
  const smpPkDb = toDb(smpPk);
  for (let c = 0; c < ch; c++) {
    const offset = dcSums[c] / Math.max(len, 1);
    if (Math.abs(offset) > Math.abs(dcOffset)) dcOffset = offset;
  }

  report('計算 4x Estimated True Peak…', 0.28);
  const tpDb = Math.max(...channels.map(truePeak), toDb(0));

  report('計算 K-Weighting 閘門響度…', 0.48);
  const kwRms = integratedLoudness(channels, sr);

  report('分析動態範圍與靜音谷底…', 0.65);
  const fLen = Math.max(1, Math.round(sr * 0.05));
  const fDbs = [];
  for (let i = 0; i < len; i += fLen) {
    const e = Math.min(i + fLen, len);
    let s = 0;
    for (let j = i; j < e; j++) s += mono[j] * mono[j];
    fDbs.push(toDb(Math.sqrt(s / (e - i))));
  }
  if (fDbs.length === 0) fDbs.push(toDb(0));
  const sorted = [...fDbs].sort((a, b) => a - b);
  const noiseFloor = pctile(sorted, 0.10);
  const medianDb = pctile(sorted, 0.50);
  const p95Db = pctile(sorted, 0.95);
  const lra = p95Db - noiseFloor;
  const pauseSeparationDb = medianDb - noiseFloor;

  // Pause-aware noise floor reliability check:
  // If audio has no real quiet pauses (e.g. dense continuous speech/music), the 10th percentile
  // measures speech/music energy rather than ambient room noise.
  const noiseFloorReliable = !(
    fDbs.length >= 8 &&
    noiseFloor > THRESHOLDS.pauseContinuousFloorDbfs &&
    pauseSeparationDb < THRESHOLDS.pauseSeparationDb
  );
  const noiseFloorCaveat = noiseFloorReliable
    ? ''
    : `偵測到素材缺少明顯純靜音停頓（第 50 與第 10 百分位僅差 ${pauseSeparationDb.toFixed(1)} dB），底噪估算信心偏低，已避免自動建議高強度降噪。`;

  const actFr = fDbs.filter(d => d > noiseFloor + 10);
  const actRms = actFr.length ? avg(actFr) : avg(fDbs);
  const snr = actRms - noiseFloor;
  const crest = smpPkDb - kwRms;
  const overallRms = avg(fDbs);
  const silentRatio = fDbs.filter(d => d < noiseFloor + 10).length / fDbs.length;

  // Zero-crossing rate (25ms frames)
  const zfLen = Math.max(2, Math.round(sr * 0.025));
  let zcTot = 0;
  let zcCnt = 0;
  for (let i = 0; i < len - zfLen; i += zfLen) {
    let cx = 0;
    for (let j = i + 1; j < i + zfLen; j++) {
      if ((mono[j] >= 0) !== (mono[j - 1] >= 0)) cx++;
    }
    zcTot += cx / zfLen;
    zcCnt++;
  }
  const zcr = zcCnt > 0 ? (zcTot / zcCnt) * sr : 0;

  // Stereo phase correlation & width
  let stereo = null;
  if (ch >= 2) {
    const L = channels[0];
    const R = channels[1];
    const step = Math.max(1, Math.floor(len / 200000));
    let sL = 0, sR = 0, sLL = 0, sRR = 0, sLR = 0, n = 0;
    for (let i = 0; i < len; i += step) {
      const lv = L[i];
      const rv = R[i];
      sL += lv; sR += rv; sLL += lv * lv; sRR += rv * rv; sLR += lv * rv; n++;
    }
    const invN = 1 / Math.max(n, 1);
    const mL = sL * invN;
    const mR = sR * invN;
    const cov = sLR * invN - mL * mR;
    const vL = sLL * invN - mL * mL;
    const vR = sRR * invN - mR * mR;
    const denom = Math.sqrt(Math.max(0, vL * vR));
    const corr = clamp(denom > 1e-9 ? cov / denom : 1, -1, 1);
    stereo = { corr, width: (1 - corr) / 2 };
  }

  report('執行 STFT 1/3 Octave 頻譜分析…', 0.82);
  const { ratio: specRatio, energy: specEnergy, pSib, sfm8k } = stftSpectrum(mono, sr);

  const sumR = (lo, hi) => T3.reduce((s, fc, i) => (fc >= lo && fc <= hi ? s + specRatio[i] : s), 0);
  const peakFc = (lo, hi) => {
    let mx = -Infinity;
    let fc0 = (lo + hi) / 2;
    T3.forEach((fc, i) => {
      if (fc >= lo && fc <= hi && specEnergy[i] > mx) {
        mx = specEnergy[i];
        fc0 = fc;
      }
    });
    return fc0;
  };

  const bands = {
    rumble: sumR(20, 80),
    bass: sumR(60, 250),
    lowMid: sumR(200, 400),
    mid: sumR(400, 2000),
    presence: sumR(2000, 5000),
    sibilance: sumR(5000, 8000),
    hiss: sumR(8000, 16000),
    vocalOverlap: sumR(250, 4000),
    pkRumble: peakFc(20, 100),
    pkMuddy: peakFc(200, 500),
    pkPresence: peakFc(2000, 5000),
    pkSibilance: peakFc(5000, 8000)
  };

  report('建立波形預覽峰值…', 0.94);
  const waveform = computeWaveformPeaks(mono, channels, ANALYSIS_LIMITS.waveformBins);

  report('分析完成', 1.0);
  return {
    sr,
    ch,
    dur,
    smpPkDb,
    tpDb,
    kwRms,
    noiseFloor,
    noiseFloorReliable,
    noiseFloorCaveat,
    pauseSeparationDb,
    medianDb,
    actRms,
    overallRms,
    snr,
    crest,
    peakToLoudness: crest,
    lra,
    nearPeakCount,
    dcOffset,
    silentRatio,
    zcr,
    stereo,
    bands,
    specRatio,
    specEnergy,
    pSib,
    sfm8k,
    waveform,
    channelCaveat: ch > 2
      ? '超過雙聲道：Estimated Integrated Loudness 採各聲道等權加總；頻譜、噪音與波形仍由平均 mono downmix 衍生。'
      : undefined
  };
}
