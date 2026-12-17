import { ANALYSIS_LIMITS, PLATFORM_PRESETS, T3, THRESHOLDS, clamp, round1, toDb } from '../config.js';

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
const round2 = v => Math.round(v * 100) / 100;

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

function computeKwSubBlockEnergy(channels, sr) {
  const len = channels[0]?.length || 0;
  const hopSize = Math.max(1, Math.round(0.1 * sr)); // 100ms
  const numSubBlocks = Math.floor(len / hopSize);
  const subEnergy = new Float64Array(numSubBlocks);
  if (!len || !channels.length || !numSubBlocks) return { subEnergy, hopSize };

  const { hs, hp } = kwCoeffs(sr);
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
  return { subEnergy, hopSize };
}

function integratedLoudnessFromSubEnergy(subEnergy, hopSize) {
  const numSubBlocks = subEnergy.length;
  if (numSubBlocks < 4) return -70;

  const effectiveBlockSamples = hopSize * 4;
  const numBlocks = numSubBlocks - 3;
  const blockMs = new Float64Array(numBlocks);
  const blockLufs = new Float64Array(numBlocks);

  for (let b = 0; b < numBlocks; b++) {
    const sum = subEnergy[b] + subEnergy[b + 1] + subEnergy[b + 2] + subEnergy[b + 3];
    const ms = sum / effectiveBlockSamples;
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

function computeShortTerm3sBlocks(subEnergy, hopSize) {
  const winSubs = 30; // 3.0s short-term blocks updated every 100ms (EBU Tech 3342)
  const numSubBlocks = subEnergy.length;
  if (numSubBlocks < winSubs + 1) {
    return { blockLufs: new Float64Array(0), absCount: 0, loudAbs: -70 };
  }

  const blockSamples = hopSize * winSubs;
  const numBlocks = numSubBlocks - winSubs + 1;
  const blockMs = new Float64Array(numBlocks);
  const blockLufs = new Float64Array(numBlocks);

  for (let b = 0; b < numBlocks; b++) {
    let sum = 0;
    for (let k = 0; k < winSubs; k++) sum += subEnergy[b + k];
    const ms = sum / blockSamples;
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
  if (absCount === 0) return { blockLufs, absCount: 0, loudAbs: -70 };
  const loudAbs = LUFS_OFFSET + 10 * Math.log10(Math.max(absSum / absCount, 1e-12));
  return { blockLufs, absCount, loudAbs };
}

function loudnessRangeFromSubEnergy(subEnergy, hopSize) {
  const { blockLufs, absCount, loudAbs } = computeShortTerm3sBlocks(subEnergy, hopSize);
  if (absCount < 2 || blockLufs.length === 0) return 0;

  // Stage 2: Relative gate (> loudAbs - 20 LU per EBU Tech 3342)
  const relThreshold = loudAbs - 20;
  const gated = [];
  for (let b = 0; b < blockLufs.length; b++) {
    if (blockLufs[b] > -70 && blockLufs[b] > relThreshold) {
      gated.push(blockLufs[b]);
    }
  }
  if (gated.length < 2) return 0;
  gated.sort((a, b) => a - b);
  const lo = gated[Math.round((gated.length - 1) * 0.10)];
  const hi = gated[Math.round((gated.length - 1) * 0.95)];
  return Math.max(0, hi - lo);
}

const EMPTY_SEGMENT_SPREAD = {
  segmentSpreadLu: 0,
  speechSegmentWarning: false,
  speechBlockCount: 0,
  speechSegments: null,
  segmentMarkers: []
};

function analyzeSpeechSegmentSpreadFromSubEnergy(subEnergy, hopSize, dur) {
  const { blockLufs, absCount, loudAbs } = computeShortTerm3sBlocks(subEnergy, hopSize);
  if (absCount < 2 || blockLufs.length === 0) return { ...EMPTY_SEGMENT_SPREAD };

  const relThreshold = Math.max(THRESHOLDS.segmentSpeechMinLufs, loudAbs - 20);
  const valid = [];
  for (let b = 0; b < blockLufs.length; b++) {
    if (blockLufs[b] > relThreshold) {
      valid.push({ idx: b, startSec: round2(b * 0.1), lufs: blockLufs[b] });
    }
  }
  if (valid.length < THRESHOLDS.segmentMinValidBlocks) {
    return { ...EMPTY_SEGMENT_SPREAD, speechBlockCount: valid.length };
  }

  const sorted = [...valid].sort((a, b) => a.lufs - b.lufs);
  const p10 = sorted[Math.round((sorted.length - 1) * 0.10)].lufs;
  const p90 = sorted[Math.round((sorted.length - 1) * 0.90)].lufs;
  const segmentSpreadLu = round1(Math.max(0, p90 - p10));
  const speechSegmentWarning = segmentSpreadLu >= THRESHOLDS.segmentSpreadWarnLu;
  if (!speechSegmentWarning) {
    return {
      segmentSpreadLu,
      speechSegmentWarning: false,
      speechBlockCount: valid.length,
      speechSegments: null,
      segmentMarkers: []
    };
  }

  let minQuietDist = Infinity;
  for (const v of valid) {
    const d = Math.abs(v.lufs - p10);
    if (d < minQuietDist) minQuietDist = d;
  }
  const quietCands = valid.filter(v => Math.abs(v.lufs - p10) <= minQuietDist + 0.25);
  const quietBlock = quietCands[Math.floor(quietCands.length / 2)];

  const maxLufs = sorted[sorted.length - 1].lufs;
  const loudCands = valid.filter(v => v.lufs >= maxLufs - 0.25);
  const separatedLoudCands = loudCands.filter(v => Math.abs(v.startSec - quietBlock.startSec) >= 3.0);
  const loudPool = separatedLoudCands.length ? separatedLoudCands : loudCands;
  const loudBlock = loudPool[Math.floor(loudPool.length / 2)];

  const makeSeg = block => {
    const startSec = round2(clamp(block.startSec, 0, Math.max(0, dur - 0.1)));
    const endSec = round2(clamp(startSec + 3.0, startSec, dur));
    const peakSec = round2((startSec + endSec) / 2);
    return { startSec, endSec, peakSec, lufs: round1(block.lufs) };
  };

  const quietest = makeSeg(quietBlock);
  const loudest = makeSeg(loudBlock);
  const segmentMarkers = [
    {
      type: 'quiet',
      ...quietest,
      label: '段落偏小聲',
      detail: `有效語音偏小段（約 ${quietest.lufs.toFixed(1)} LUFS），建議於 PR 時間軸剪開調高 Clip Gain`
    },
    {
      type: 'loud',
      ...loudest,
      label: '段落偏大聲',
      detail: `有效語音偏大段（約 ${loudest.lufs.toFixed(1)} LUFS），建議於 PR 時間軸剪開調低 Clip Gain`
    }
  ];

  return {
    segmentSpreadLu,
    speechSegmentWarning: true,
    speechBlockCount: valid.length,
    speechSegments: { quietest, loudest },
    segmentMarkers
  };
}

/**
 * Integrated Loudness (ITU-R BS.1770-4 / EBU Tech 3341 dual gating).
 * - Fused dual-biquad streaming per channel (zero full-buffer cloning).
 * - 100ms sub-block energy accumulation + 400ms (4-sub-block) sliding blocks with -70 LUFS / -10 LU gating.
 */
export function integratedLoudness(channels, sr) {
  const len = channels[0]?.length || 0;
  if (len === 0 || !channels.length) return -70;

  const hopSize = Math.max(1, Math.round(0.1 * sr)); // 100ms
  const blockSize = Math.round(0.4 * sr); // 400ms

  // Short audio (< 400ms): keep exact LUFS calibration continuity with the first 400ms block.
  if (len < blockSize || Math.floor(len / hopSize) < 4) {
    const { hs, hp } = kwCoeffs(sr);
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

  const { subEnergy } = computeKwSubBlockEnergy(channels, sr);
  return integratedLoudnessFromSubEnergy(subEnergy, hopSize);
}

/**
 * Loudness Range (EBU Tech 3342):
 * 3.0s K-weighted blocks updated at 10 Hz, -70 LUFS / -20 LU dual gating, P95 - P10 spread in LU.
 */
export function loudnessRange(channels, sr) {
  const len = channels[0]?.length || 0;
  if (!len || !channels.length || !sr) return 0;
  const { subEnergy, hopSize } = computeKwSubBlockEnergy(channels, sr);
  return loudnessRangeFromSubEnergy(subEnergy, hopSize);
}

/**
 * Active Speech Segment Spread (P90 - P10 of 3.0s short-term LUFS > -55 LUFS and > I_abs - 20 LU).
 */
export function analyzeSegmentSpread(channels, sr) {
  const len = channels[0]?.length || 0;
  if (!len || !channels.length || !sr) return { ...EMPTY_SEGMENT_SPREAD };
  const dur = len / sr;
  const { subEnergy, hopSize } = computeKwSubBlockEnergy(channels, sr);
  return analyzeSpeechSegmentSpreadFromSubEnergy(subEnergy, hopSize, dur);
}

function besselI0(x) {
  let sum = 1;
  let term = 1;
  const x2 = (x * x) / 4;
  for (let k = 1; k <= 25; k++) {
    term *= x2 / (k * k);
    sum += term;
  }
  return sum;
}

function sinc(x) {
  if (Math.abs(x) < 1e-12) return 1;
  return Math.sin(Math.PI * x) / (Math.PI * x);
}

function makePolyphaseTaps(frac, halfLen = 6, beta = 7.0, cutoff = 0.85) {
  const taps = new Float64Array(halfLen * 2);
  const i0b = besselI0(beta);
  let sum = 0;
  for (let t = 0; t < halfLen * 2; t++) {
    const k = t - (halfLen - 1);
    const d = k - frac;
    const u = d / halfLen;
    const w = Math.abs(u) < 1 ? besselI0(beta * Math.sqrt(1 - u * u)) / i0b : 0;
    const h = sinc(cutoff * d) * w;
    taps[t] = h;
    sum += h;
  }
  for (let t = 0; t < taps.length; t++) taps[t] /= sum;
  return taps;
}

const TP_H25 = makePolyphaseTaps(0.25, 6, 7.0, 0.85);
const TP_H50 = makePolyphaseTaps(0.50, 6, 7.0, 0.85);
const TP_H75 = makePolyphaseTaps(0.75, 6, 7.0, 0.85);
export const TRUE_PEAK_FIR_TAPS = { h25: TP_H25, h50: TP_H50, h75: TP_H75 };

const tapsL1 = taps => taps.reduce((s, v) => s + Math.abs(v), 0);
const TP_MAX_L1 = Math.max(tapsL1(TP_H25), tapsL1(TP_H50), tapsL1(TP_H75));
// Strictly below 1 / TP_MAX_L1 (with FP margin) so pruned neighborhoods cannot exceed currentMax.
const TP_PRUNE_FACTOR = 0.99 / TP_MAX_L1;

function evalTruePeakInterval(ch, n, i) {
  let v1 = 0;
  let v2 = 0;
  let v3 = 0;
  if (i >= 5 && i + 6 < n) {
    const s0 = ch[i - 5], s1 = ch[i - 4], s2 = ch[i - 3], s3 = ch[i - 2], s4 = ch[i - 1], s5 = ch[i];
    const s6 = ch[i + 1], s7 = ch[i + 2], s8 = ch[i + 3], s9 = ch[i + 4], s10 = ch[i + 5], s11 = ch[i + 6];
    v1 = TP_H25[0] * s0 + TP_H25[1] * s1 + TP_H25[2] * s2 + TP_H25[3] * s3
      + TP_H25[4] * s4 + TP_H25[5] * s5 + TP_H25[6] * s6 + TP_H25[7] * s7
      + TP_H25[8] * s8 + TP_H25[9] * s9 + TP_H25[10] * s10 + TP_H25[11] * s11;
    v2 = TP_H50[0] * (s0 + s11) + TP_H50[1] * (s1 + s10) + TP_H50[2] * (s2 + s9)
      + TP_H50[3] * (s3 + s8) + TP_H50[4] * (s4 + s7) + TP_H50[5] * (s5 + s6);
    v3 = TP_H75[0] * s0 + TP_H75[1] * s1 + TP_H75[2] * s2 + TP_H75[3] * s3
      + TP_H75[4] * s4 + TP_H75[5] * s5 + TP_H75[6] * s6 + TP_H75[7] * s7
      + TP_H75[8] * s8 + TP_H75[9] * s9 + TP_H75[10] * s10 + TP_H75[11] * s11;
  } else {
    for (let t = 0; t < 12; t++) {
      let idx = i - 5 + t;
      if (idx < 0) idx = 0;
      else if (idx >= n) idx = n - 1;
      const s = ch[idx];
      v1 += TP_H25[t] * s;
      v2 += TP_H50[t] * s;
      v3 += TP_H75[t] * s;
    }
  }
  return Math.max(Math.abs(v1), Math.abs(v2), Math.abs(v3));
}

/**
 * Pruned 4x 12-tap Kaiser-windowed sinc Polyphase FIR Estimated True Peak (ITU-R BS.1770-4 / EBU Tech 3341).
 * Any 12-sample neighborhood whose max sample magnitude is <= currentMax * TP_PRUNE_FACTOR
 * cannot mathematically exceed currentMax, yielding exact parity while skipping quiet regions.
 */
export function truePeak(channel) {
  const n = channel.length;
  let mx = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(channel[i]);
    if (a > mx) mx = a;
  }
  if (n < 2 || mx === 0) return toDb(mx);

  let threshold = mx * TP_PRUNE_FACTOR;
  let nextEval = 0;
  for (let j = 0; j < n; j++) {
    if (Math.abs(channel[j]) <= threshold) continue;
    const iStart = Math.max(nextEval, j - 6);
    const iEnd = Math.min(n - 2, j + 5);
    for (let i = iStart; i <= iEnd; i++) {
      const cand = evalTruePeakInterval(channel, n, i);
      if (cand > mx) {
        mx = cand;
        threshold = mx * TP_PRUNE_FACTOR;
      }
    }
    if (iEnd + 1 > nextEval) nextEval = iEnd + 1;
  }
  return toDb(mx);
}

/**
 * Compute per-100ms window peak dB across all channels (including pruned 4x polyphase FIR ISP checks
 * when sample magnitude >= 0.45), enabling dynamic peak-exceedance marker detection at any target ceiling.
 */
export function computeWindowPeakDb(channels, sr) {
  const len = channels[0]?.length || 0;
  const chCount = channels.length;
  if (!len || !chCount || !sr) return new Float32Array(0);

  const winSamples = Math.max(1, Math.round(sr * 0.1));
  const numWindows = Math.ceil(len / winSamples);
  const out = new Float32Array(numWindows);

  for (let w = 0; w < numWindows; w++) {
    const s0 = w * winSamples;
    const s1 = Math.min(len, s0 + winSamples);
    let winMax = 0;
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      for (let i = s0; i < s1; i++) {
        const a = Math.abs(ch[i]);
        if (a > winMax) winMax = a;
      }
    }
    if (winMax >= 0.45 && s1 - s0 >= 2) {
      let threshold = winMax * TP_PRUNE_FACTOR;
      const ispEnd = Math.min(s1, len - 1);
      if (ispEnd > s0) {
        const jStart = Math.max(0, s0 - 5);
        const jEnd = Math.min(len - 1, ispEnd + 5);
        for (let c = 0; c < chCount; c++) {
          const ch = channels[c];
          let nextEval = s0;
          for (let j = jStart; j <= jEnd; j++) {
            if (Math.abs(ch[j]) <= threshold) continue;
            const iStart = Math.max(nextEval, j - 6);
            const iEnd = Math.min(ispEnd - 1, j + 5);
            for (let i = iStart; i <= iEnd; i++) {
              const cand = evalTruePeakInterval(ch, len, i);
              if (cand > winMax) {
                winMax = cand;
                threshold = winMax * TP_PRUNE_FACTOR;
              }
            }
            if (iEnd + 1 > nextEval) nextEval = iEnd + 1;
          }
        }
      }
    }
    out[w] = toDb(winMax);
  }
  return out;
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
      sfm8k: 1,
      sibilanceFrames: []
    };
  }

  const step = Math.max(1, Math.floor(totalFr / STFT_MAX_FRAMES));
  const half = FFT_SIZE / 2;
  const ap = new Float64Array(half);
  const sibPeak = new Float64Array(half);
  // Single reusable FFT work buffer pair (zero heap allocations inside frame loop)
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);

  const bHz = sr / FFT_SIZE;
  const sibLo = Math.floor(5000 / bHz);
  const sibHi = Math.min(half - 1, Math.ceil(8000 / bHz));
  const broadLo = Math.max(1, Math.floor(80 / bHz));
  const broadHi = Math.min(half - 1, Math.ceil(16000 / bHz));
  const sibilanceFrames = [];

  const processFrame = s => {
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = mono[s + i] * HANN_WINDOW[i];
      im[i] = 0;
    }
    fft2048(re, im);
    let sibPow = 0;
    let broadPow = 0;
    for (let k = 0; k < half; k++) {
      const pow = re[k] * re[k] + im[k] * im[k];
      ap[k] += pow;
      if (pow > sibPeak[k]) sibPeak[k] = pow;
      if (k >= sibLo && k <= sibHi) sibPow += pow;
      if (k >= broadLo && k <= broadHi) broadPow += pow;
    }
    const sibRatio = broadPow > 1e-24 ? sibPow / broadPow : 0;
    const frameDb = 10 * Math.log10(Math.max(broadPow / HANN_NORM_DENOM, 1e-24));
    sibilanceFrames.push({
      tSec: (s + FFT_SIZE * 0.5) / sr,
      sibRatio,
      frameDb
    });
  };

  let cnt = 0;
  for (let fr = 0; fr < totalFr; fr += step) {
    const s = fr * STFT_HOP;
    if (s + FFT_SIZE > mono.length) break;
    processFrame(s);
    cnt++;
  }

  // Guarantee the final complete frame is always included even when step > 1
  const lastFr = totalFr - 1;
  if (lastFr % step !== 0) {
    const s = lastFr * STFT_HOP;
    if (s + FFT_SIZE <= mono.length) {
      processFrame(s);
      cnt++;
    }
  }

  for (let k = 0; k < half; k++) ap[k] /= cnt;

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

  return { ratio, energy, pSib, sfm8k, sibilanceFrames };
}

function detectSibilanceSegments(sibilanceFrames, noiseFloor, noiseFloorReliable, overallRms, overallSibRatio, monoSafe, dur) {
  if (!monoSafe || !Array.isArray(sibilanceFrames) || !sibilanceFrames.length) return [];
  const elevatedOverall = overallSibRatio > THRESHOLDS.sibilanceRatio * 0.7;
  const sibThresh = Math.max(THRESHOLDS.sibilanceRatio * 1.8, 0.12);
  const activeDbMin = noiseFloorReliable ? noiseFloor + 10 : Math.min(noiseFloor + 3, overallRms - 10);

  const hits = [];
  for (const fr of sibilanceFrames) {
    const isHit = (elevatedOverall && fr.sibRatio > sibThresh && fr.frameDb > activeDbMin)
      || (fr.sibRatio > 0.22 && fr.frameDb > activeDbMin);
    if (isHit) hits.push(fr);
  }
  if (!hits.length) return [];

  const segments = [];
  let cur = {
    startSec: hits[0].tSec,
    endSec: hits[0].tSec,
    peakSec: hits[0].tSec,
    score: hits[0].sibRatio
  };
  for (let i = 1; i < hits.length; i++) {
    const h = hits[i];
    if (h.tSec - cur.endSec <= 0.6) {
      cur.endSec = h.tSec;
      if (h.sibRatio > cur.score) {
        cur.score = h.sibRatio;
        cur.peakSec = h.tSec;
      }
    } else {
      segments.push(cur);
      cur = { startSec: h.tSec, endSec: h.tSec, peakSec: h.tSec, score: h.sibRatio };
    }
  }
  segments.push(cur);

  return segments.map(seg => {
    const startSec = round2(clamp(seg.startSec, 0, dur));
    const endSec = round2(clamp(Math.max(seg.endSec, startSec + 0.15), 0, dur));
    const peakSec = round2(clamp(seg.peakSec, 0, dur));
    const score = round2(seg.score);
    return {
      type: 'sibilance',
      startSec,
      endSec,
      peakSec,
      score,
      label: '齒音偏重',
      detail: `5–8kHz 瞬態齒音佔比 ${(score * 100).toFixed(0)}%，建議於 Slot 2 DeEsser 收斂`
    };
  });
}

function detectNoisePauseSegments(fDbs, frameSec, noiseFloor, noiseFloorReliable, monoSafe, dur) {
  if (!monoSafe || !noiseFloorReliable || noiseFloor <= THRESHOLDS.noiseBaseDbfs || !fDbs.length) {
    return [];
  }

  const hits = [];
  for (let i = 0; i < fDbs.length; i++) {
    const db = fDbs[i];
    if (db <= noiseFloor + 8 && db > THRESHOLDS.noiseBaseDbfs) {
      hits.push({ idx: i, tSec: i * frameSec, db });
    }
  }
  if (!hits.length) return [];

  const runs = [];
  let cur = {
    startSec: hits[0].tSec,
    endSec: hits[0].tSec + frameSec,
    sumDb: hits[0].db,
    count: 1
  };
  for (let i = 1; i < hits.length; i++) {
    const h = hits[i];
    if (h.tSec - cur.endSec < 0.3) {
      cur.endSec = h.tSec + frameSec;
      cur.sumDb += h.db;
      cur.count++;
    } else {
      runs.push(cur);
      cur = { startSec: h.tSec, endSec: h.tSec + frameSec, sumDb: h.db, count: 1 };
    }
  }
  runs.push(cur);

  return runs
    .filter(r => r.endSec - r.startSec >= 0.25)
    .map(r => {
      const startSec = round2(clamp(r.startSec, 0, dur));
      const endSec = round2(clamp(r.endSec, 0, dur));
      const valueDb = round1(r.sumDb / r.count);
      return {
        type: 'noise',
        startSec,
        endSec,
        peakSec: round2((startSec + endSec) / 2),
        valueDb,
        label: '底噪停頓',
        detail: `停頓段底噪約 ${valueDb.toFixed(1)} dBFS（高於 ${THRESHOLDS.noiseBaseDbfs} dBFS 門檻）`
      };
    });
}

/**
 * Resolve dynamic waveform problem markers (peak exceedance at current targetTp, speech segment spread, sibilance, noisy pauses).
 * Caps quick-jump `top` list at 5 items while preserving representation across detected issue types.
 */
export function resolveProblemMarkers(analysis, targetTpDb = PLATFORM_PRESETS.company_loud.targetTp, options = {}) {
  const tl = analysis?.problemTimeline;
  if (!tl) return { all: [], top: [] };
  const includeSegmentMarkers = options.includeSegmentMarkers !== false;

  const dur = Number.isFinite(analysis.dur) ? analysis.dur : 0;
  const winSec = tl.windowSec || 0.1;
  const winPeaks = tl.windowPeakDb || [];
  const peakSegments = [];

  let cur = null;
  for (let i = 0; i < winPeaks.length; i++) {
    const pk = winPeaks[i];
    if (pk > targetTpDb) {
      const t0 = i * winSec;
      const t1 = Math.min(dur > 0 ? dur : (i + 1) * winSec, (i + 1) * winSec);
      if (cur && t0 - cur.endSec < 0.5) {
        cur.endSec = t1;
        if (pk > cur.peakDb) {
          cur.peakDb = pk;
          cur.peakSec = (t0 + t1) / 2;
        }
      } else {
        if (cur) peakSegments.push(cur);
        cur = { startSec: t0, endSec: t1, peakSec: (t0 + t1) / 2, peakDb: pk };
      }
    }
  }
  if (cur) peakSegments.push(cur);

  if (peakSegments.length === 0 && dur > 0 && Number.isFinite(analysis.tpDb) && analysis.tpDb > targetTpDb) {
    peakSegments.push({
      startSec: 0,
      endSec: Math.min(dur, winSec),
      peakSec: Math.min(dur, winSec) / 2,
      peakDb: analysis.tpDb
    });
  }

  const peakMarkers = peakSegments.map(seg => {
    const peakDb = round1(seg.peakDb);
    return {
      type: 'peak',
      startSec: round2(clamp(seg.startSec, 0, dur)),
      endSec: round2(clamp(Math.max(seg.endSec, seg.startSec + 0.1), 0, dur)),
      peakSec: round2(clamp(seg.peakSec, 0, dur)),
      peakDb,
      label: '爆音風險',
      detail: `峰值達 ${peakDb.toFixed(1)} dBTP，超過上限 ${targetTpDb.toFixed(1)} dBTP`
    };
  });

  const all = [
    ...peakMarkers,
    ...(includeSegmentMarkers ? (tl.segmentMarkers || []) : []),
    ...(tl.sibilanceSegments || []),
    ...(tl.noiseSegments || [])
  ].sort((a, b) => a.startSec - b.startSec);

  if (all.length === 0) return { all: [], top: [] };

  const severity = m => {
    if (m.type === 'peak') return 100 + Math.max(0, (m.peakDb ?? targetTpDb) - targetTpDb) * 10;
    if (m.type === 'loud') return 85;
    if (m.type === 'quiet') return 80;
    if (m.type === 'sibilance') return 50 + (m.score ?? 0) * 100;
    return 30 + Math.max(0, (m.valueDb ?? THRESHOLDS.noiseBaseDbfs) - THRESHOLDS.noiseBaseDbfs);
  };

  const ranked = all.map((m, idx) => ({ m, idx, sev: severity(m) }));
  const pickedIds = new Set();

  for (const type of ['peak', 'loud', 'quiet', 'sibilance', 'noise']) {
    const bestOfType = ranked
      .filter(item => item.m.type === type)
      .sort((a, b) => b.sev - a.sev)[0];
    if (bestOfType && pickedIds.size < 5) {
      pickedIds.add(bestOfType.idx);
    }
  }

  ranked
    .slice()
    .sort((a, b) => b.sev - a.sev)
    .forEach(item => {
      if (pickedIds.size < 5) pickedIds.add(item.idx);
    });

  const top = ranked
    .filter(item => pickedIds.has(item.idx))
    .sort((a, b) => a.m.startSec - b.m.startSec)
    .map(item => item.m);

  return { all, top };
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
export function analyzeAudio(input, onProgress, options = {}) {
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
  const windowPeakDb = computeWindowPeakDb(channels, sr);

  report('計算 K-Weighting 閘門響度與 LRA…', 0.48);
  const blockSize = Math.round(0.4 * sr);
  const hopSize = Math.max(1, Math.round(0.1 * sr));
  const useSubBlocks = len >= blockSize && Math.floor(len / hopSize) >= 4;
  const kwSub = useSubBlocks ? computeKwSubBlockEnergy(channels, sr) : null;
  const kwRms = kwSub
    ? integratedLoudnessFromSubEnergy(kwSub.subEnergy, kwSub.hopSize)
    : integratedLoudness(channels, sr);
  const lra = kwSub ? loudnessRangeFromSubEnergy(kwSub.subEnergy, kwSub.hopSize) : 0;
  const segmentSpread = kwSub
    ? analyzeSpeechSegmentSpreadFromSubEnergy(kwSub.subEnergy, kwSub.hopSize, dur)
    : { ...EMPTY_SEGMENT_SPREAD };

  report('分析底噪與靜音停頓…', 0.65);
  const fLen = Math.max(1, Math.round(sr * 0.05));
  const frameSec = sr > 0 ? fLen / sr : 0.05;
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
  const monoSafe = !stereo || stereo.corr >= 0;

  report('執行 STFT 1/3 Octave 頻譜分析…', 0.82);
  const { ratio: specRatio, energy: specEnergy, pSib, sfm8k, sibilanceFrames } = stftSpectrum(mono, sr);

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

  report('偵測波形問題區段與建立波峰…', 0.94);
  const sibilanceSegments = detectSibilanceSegments(
    sibilanceFrames,
    noiseFloor,
    noiseFloorReliable,
    overallRms,
    bands.sibilance,
    monoSafe,
    dur
  );
  const noiseSegments = detectNoisePauseSegments(fDbs, frameSec, noiseFloor, noiseFloorReliable, monoSafe, dur);
  const problemTimeline = {
    windowSec: 0.1,
    windowPeakDb,
    sibilanceSegments,
    noiseSegments,
    segmentMarkers: segmentSpread.segmentMarkers
  };
  const targetTpDb = Number.isFinite(options?.targetTp) ? options.targetTp : PLATFORM_PRESETS.company_loud.targetTp;
  const markers = resolveProblemMarkers({ dur, tpDb, problemTimeline }, targetTpDb);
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
    segmentSpreadLu: segmentSpread.segmentSpreadLu,
    speechSegmentWarning: segmentSpread.speechSegmentWarning,
    speechSegments: segmentSpread.speechSegments,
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
    problemTimeline,
    markers,
    channelCaveat: ch > 2
      ? '超過雙聲道：Estimated Integrated Loudness 採各聲道等權加總；頻譜、噪音與波形仍由平均 mono downmix 衍生。'
      : undefined
  };
}
