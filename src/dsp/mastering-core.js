import { clamp, dbToGain, toDb } from '../config.js';
import { analyzeAudio, integratedLoudness, truePeak } from './analysis-core.js';

/**
 * Remove DC offset from each channel in-place when offset exceeds subtle threshold.
 */
export function removeDcOffset(channels, threshold = 0.005) {
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    if (!ch.length) continue;
    let sum = 0;
    for (let i = 0; i < ch.length; i++) sum += ch[i];
    const mean = sum / ch.length;
    if (Math.abs(mean) > threshold) {
      for (let i = 0; i < ch.length; i++) ch[i] -= mean;
    }
  }
}

/**
 * Subtle offline broadband noise-gate / downward-expander pass for Voice Repair stage.
 * Attenuates only frames below the detected noise gate threshold with smooth attack/release
 * so speech transients stay intact and avoids metallic artifacts.
 */
export function applyGentleNoiseGate(channels, sr, { thresholdDb = -46, reductionDb = 6, attackMs = 8, releaseMs = 120 } = {}) {
  const len = channels[0]?.length || 0;
  if (!len || reductionDb <= 0.1) return;

  const win = Math.max(1, Math.round(sr * 0.02)); // 20ms RMS window
  const thrLin = dbToGain(thresholdDb);
  const floorGain = dbToGain(-Math.abs(reductionDb));
  const atkCoef = Math.exp(-1 / Math.max(1, (attackMs / 1000) * sr));
  const relCoef = Math.exp(-1 / Math.max(1, (releaseMs / 1000) * sr));

  // Build smoothed RMS envelope across channels
  const env = new Float32Array(len);
  let sumSq = 0;
  const invCh = 1 / channels.length;
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (let c = 0; c < channels.length; c++) s += channels[c][i] * channels[c][i];
    sumSq += s * invCh;
    if (i >= win) {
      let old = 0;
      for (let c = 0; c < channels.length; c++) old += channels[c][i - win] * channels[c][i - win];
      sumSq = Math.max(0, sumSq - old * invCh);
    }
    env[i] = Math.sqrt(sumSq / Math.min(i + 1, win));
  }

  let gain = 1;
  for (let i = 0; i < len; i++) {
    const target = env[i] >= thrLin
      ? 1
      : floorGain + (1 - floorGain) * Math.pow(clamp(env[i] / Math.max(thrLin, 1e-9), 0, 1), 2);
    const coef = target > gain ? atkCoef : relCoef;
    gain = coef * gain + (1 - coef) * target;
    for (let c = 0; c < channels.length; c++) channels[c][i] *= gain;
  }
}

/**
 * Look-Ahead True-Peak Limiter (linked stereo/multichannel).
 * Evaluates 4x Catmull-Rom inter-sample peak per frame with a smooth look-ahead window
 * so output Estimated True Peak stays cleanly below ceilingDbtp without hard clipping.
 */
export function applyLookAheadLimiter(channels, sr, ceilingDbtp = -1.0, lookAheadMs = 5, releaseMs = 50) {
  const chCount = channels.length;
  const len = channels[0]?.length || 0;
  if (!chCount || len === 0) return;

  // Apply 0.08 dB safety margin inside the limiter so 4x True Peak never nudges over ceiling
  const ceilingLin = dbToGain(ceilingDbtp - 0.08);
  const lookAheadSamples = Math.max(1, Math.round((lookAheadMs / 1000) * sr));
  const releaseCoef = Math.exp(-1 / Math.max(1, (releaseMs / 1000) * sr));

  // Step 1: Linked inter-sample peak envelope per sample frame
  const peakEnv = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let pk = 0;
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      const p1 = ch[i];
      const a1 = Math.abs(p1);
      if (a1 > pk) pk = a1;
      if (i < len - 1) {
        const p0 = ch[i > 0 ? i - 1 : i];
        const p2 = ch[i + 1];
        const p3 = ch[i + 2 < len ? i + 2 : i + 1];
        if (Math.max(Math.abs(p0), a1, Math.abs(p2), Math.abs(p3)) > ceilingLin * 0.72) {
          const a0 = 2 * p1;
          const b1 = -p0 + p2;
          const b2 = 2 * p0 - 5 * p1 + 4 * p2 - p3;
          const b3 = -p0 + 3 * p1 - 3 * p2 + p3;
          const v1 = Math.abs(0.5 * (a0 + b1 * 0.25 + b2 * 0.0625 + b3 * 0.015625));
          const v2 = Math.abs(0.5 * (a0 + b1 * 0.5 + b2 * 0.25 + b3 * 0.125));
          const v3 = Math.abs(0.5 * (a0 + b1 * 0.75 + b2 * 0.5625 + b3 * 0.421875));
          const isp = Math.max(v1, v2, v3);
          if (isp > pk) pk = isp;
        }
      }
    }
    peakEnv[i] = pk;
  }

  // Step 2: Sliding maximum over look-ahead window using a monotonic deque (O(N))
  const neededGain = new Float32Array(len);
  const deque = new Int32Array(len);
  let head = 0;
  let tail = 0;
  for (let i = len - 1; i >= 0; i--) {
    const val = peakEnv[i];
    while (tail > head && peakEnv[deque[tail - 1]] <= val) tail--;
    deque[tail++] = i;
    if (deque[head] > i + lookAheadSamples) head++;
    const winMax = peakEnv[deque[head]];
    neededGain[i] = winMax > ceilingLin ? ceilingLin / winMax : 1.0;
  }

  // Step 3: Smooth gain reduction with fast attack and exponential release
  const attackCoef = Math.exp(-1 / Math.max(1, lookAheadSamples * 0.35));
  let currentGain = 1.0;
  for (let i = 0; i < len; i++) {
    const target = neededGain[i];
    if (target < currentGain) {
      currentGain = Math.min(target, attackCoef * currentGain + (1 - attackCoef) * target);
    } else {
      currentGain = releaseCoef * currentGain + (1 - releaseCoef) * target;
    }
    for (let c = 0; c < chCount; c++) {
      channels[c][i] *= currentGain;
    }
  }

  // Final safety check: if an isolated inter-sample peak still edges past ceilingLin, scale cleanly
  let maxTp = -240;
  for (let c = 0; c < chCount; c++) {
    const tp = truePeak(channels[c]);
    if (tp > maxTp) maxTp = tp;
  }
  if (maxTp > ceilingDbtp) {
    const trim = dbToGain(ceilingDbtp - maxTp - 0.05);
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      for (let i = 0; i < len; i++) ch[i] *= trim;
    }
  }
}

/**
 * Full offline finishing pass inside Worker for an independent stem (Voice or BGM):
 * DC cleanup -> optional noise gate -> optional loudness trim -> Look-Ahead True-Peak Limiter -> verification stats -> WAV encode.
 */
export function finalizeMasterAndEncode(channels, sr, {
  targetLufs = null,
  ceilingDbtp = -1.0,
  applyLimiter = true,
  applyLoudnessTrim = true,
  noiseGate = null,
  bitDepth = 24
} = {}, onProgress) {
  const report = (stage, progress) => {
    if (typeof onProgress === 'function') onProgress(stage, progress);
  };

  report('清理直流偏移與底噪平滑…', 0.2);
  removeDcOffset(channels);
  if (noiseGate && noiseGate.enabled) {
    applyGentleNoiseGate(channels, sr, noiseGate);
  }

  // Loudness trim pass so exported stem lands accurately on target LUFS (including BGM bed level) before limiting
  if (applyLoudnessTrim && Number.isFinite(targetLufs)) {
    report('校正輸出目標響度…', 0.42);
    const currentLufs = integratedLoudness(channels, sr);
    if (currentLufs > -65) {
      const trimDb = clamp(targetLufs - currentLufs, -30, 24);
      if (Math.abs(trimDb) > 0.15) {
        const g = dbToGain(trimDb);
        for (let c = 0; c < channels.length; c++) {
          const ch = channels[c];
          for (let i = 0; i < ch.length; i++) ch[i] *= g;
        }
      }
    }
  }

  if (applyLimiter) {
    report('套用 Look-Ahead True-Peak Limiter…', 0.65);
    applyLookAheadLimiter(channels, sr, ceilingDbtp, 5, 50);
  }

  report('驗證處理後響度與峰值…', 0.82);
  const after = analyzeAudio({ channels, sampleRate: sr, duration: (channels[0]?.length || 0) / sr });

  report(`編碼 ${bitDepth}-bit PCM WAV…`, 0.92);
  const wavBuffer = encodeWav(channels, sr, bitDepth);
  report('匯出完成', 1.0);

  return {
    wavBuffer,
    afterStats: {
      kwRms: after.kwRms,
      tpDb: after.tpDb,
      smpPkDb: after.smpPkDb,
      peakToLoudness: after.peakToLoudness,
      lra: after.lra,
      nearPeakCount: after.nearPeakCount,
      dur: after.dur,
      sr: after.sr,
      ch: after.ch
    }
  };
}

/**
 * Lossless RIFF/WAVE PCM Encoder (supports 16-bit and 24-bit integer PCM).
 */
export function encodeWav(channels, sampleRate, bitDepth = 24) {
  const numChannels = channels.length;
  const numFrames = channels[0]?.length || 0;
  const bytesPerSample = bitDepth === 16 ? 2 : 3;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (bytesPerSample === 2) {
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numChannels; c++) {
        const s = clamp(channels[c][i], -1, 1);
        const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
        view.setInt16(offset, clamp(int16, -32768, 32767), true);
        offset += 2;
      }
    }
  } else {
    const outBytes = new Uint8Array(buffer);
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numChannels; c++) {
        const s = clamp(channels[c][i], -1, 1);
        const int24 = s < 0 ? Math.round(s * 0x800000) : Math.round(s * 0x7fffff);
        const clamped = clamp(int24, -8388608, 8388607);
        outBytes[offset] = clamped & 0xff;
        outBytes[offset + 1] = (clamped >> 8) & 0xff;
        outBytes[offset + 2] = (clamped >> 16) & 0xff;
        offset += 3;
      }
    }
  }
  return buffer;
}
