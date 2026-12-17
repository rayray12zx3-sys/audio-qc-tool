import assert from 'node:assert/strict';
import { analyzeAudio, integratedLoudness, truePeak } from '../src/dsp/analysis-core.js';
import {
  applyLookAheadLimiter,
  encodeWav,
  finalizeMasterAndEncode
} from '../src/dsp/mastering-core.js';

function buffer(channels, sampleRate = 48000) {
  return {
    numberOfChannels: channels.length,
    length: channels[0]?.length || 0,
    sampleRate,
    duration: (channels[0]?.length || 0) / sampleRate,
    getChannelData: index => channels[index]
  };
}
const db = amplitude => 20 * Math.log10(amplitude);
function approx(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} not within ${tolerance} of ${expected}`);
}
function assertFiniteDeep(value, p = 'result') {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), `${p} must be finite`);
  else if (ArrayBuffer.isView(value) || Array.isArray(value)) Array.from(value).forEach((item, index) => assertFiniteDeep(item, `${p}[${index}]`));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => assertFiniteDeep(item, `${p}.${key}`));
}

// 1. Mono baseline and identical stereo must use equal channel weights (+3.01 dB).
const mono = new Float32Array(48000).fill(0.1);
const monoResult = analyzeAudio(buffer([mono]));
const stereoResult = analyzeAudio(buffer([mono, mono]));
approx(stereoResult.kwRms - monoResult.kwRms, 3.0103, 0.08, 'identical stereo loudness');

// 2. Channel-safe Sample Peak & de-duplicated near-peak count.
const leftHot = new Float32Array([0.99, 0.99, 0.1, 0]);
const rightHot = new Float32Array([0.99, 0, 0.99, 0]);
const hot = analyzeAudio(buffer([leftHot, rightHot]));
approx(hot.smpPkDb, db(0.99), 0.001, 'left-only sample peak');
assert.equal(hot.nearPeakCount, 3, 'near-peak counts each sample frame once');

// 3. Largest signed DC offset wins by absolute magnitude.
const dc = analyzeAudio(buffer([new Float32Array(64).fill(-0.2), new Float32Array(64).fill(0.1)]));
approx(dc.dcOffset, -0.2, 1e-6, 'DC offset preserves largest channel sign');

// 4. Anti-phase correlation & width.
const anti = new Float32Array(48000);
for (let i = 0; i < anti.length; i++) anti[i] = Math.sin(i / 20) * 0.5;
const antiResult = analyzeAudio(buffer([anti, Float32Array.from(anti, x => -x)]));
assert.ok(antiResult.stereo.corr < -0.99, 'anti-phase correlation detected');
assert.ok(antiResult.smpPkDb > -7, 'anti-phase sample peak remains channel-safe');
assert.ok(antiResult.stereo.width > 0.99, 'anti-phase width remains wide');
assert.ok(stereoResult.stereo.width < 0.01, 'identical stereo width remains narrow');

// 5. True Peak edge cases & pruned vs unpruned exact parity.
assert.equal(truePeak(new Float32Array(0)), -240, 'zero-length true peak');
approx(truePeak(new Float32Array([0.5])), db(0.5), 0.001, 'one-sample true peak');
approx(analyzeAudio(buffer([new Float32Array([0.5]), new Float32Array([0])])).tpDb, db(0.5), 0.001, 'short multi-channel true peak');
assert.doesNotThrow(() => analyzeAudio(buffer([new Float32Array(0)])), 'zero-length analysis safe');
assertFiniteDeep(analyzeAudio(buffer([new Float32Array(0), new Float32Array(0)])), 'zero-length finite');

const ispSignal = new Float32Array(4096);
for (let i = 0; i < ispSignal.length; i++) {
  // 12kHz at 48kHz shifted by pi/4 generates strong inter-sample peaks exceeding sample peak
  ispSignal[i] = 0.7 * Math.sin((Math.PI / 2) * i + Math.PI / 4) * (i > 1500 && i < 2000 ? 1 : 0.2);
}
function bruteForceTruePeak(ch) {
  let mx = 0;
  for (let i = 0; i < ch.length; i++) mx = Math.max(mx, Math.abs(ch[i]));
  for (let i = 0; i < ch.length - 1; i++) {
    const p0 = ch[i > 0 ? i - 1 : i], p1 = ch[i], p2 = ch[i + 1], p3 = ch[i + 2 < ch.length ? i + 2 : i + 1];
    for (let k = 1; k <= 3; k++) {
      const t = k * 0.25, t2 = t * t, t3 = t2 * t;
      const v = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      mx = Math.max(mx, Math.abs(v));
    }
  }
  return 20 * Math.log10(Math.max(mx, 1e-12));
}
approx(truePeak(ispSignal), bruteForceTruePeak(ispSignal), 1e-9, 'pruned truePeak matches unpruned reference bit-for-bit');

// 6. 399.98ms / 400ms loudness continuity (100ms sub-block engine).
const loud39998 = integratedLoudness([new Float32Array(19199).fill(0.1)], 48000);
const loud400 = integratedLoudness([new Float32Array(19200).fill(0.1)], 48000);
approx(loud39998, loud400, 0.002, '399.98ms/400ms loudness continuity');

// 7. Hann coherent-gain normalization & final complete STFT frame.
const N = 2048, hop = 512, sampleRate = 48000, toneBin = 256;
const fullTone = new Float32Array(N);
for (let i = 0; i < N; i++) fullTone[i] = 0.5 * Math.sin((2 * Math.PI * toneBin * i) / N);
approx(analyzeAudio(buffer([fullTone], sampleRate)).pSib, db(0.5), 0.08, 'P_Sib uses Hann coherent-gain normalization');

const tailTone = new Float32Array(N + hop);
for (let i = N; i < tailTone.length; i++) tailTone[i] = 0.5 * Math.sin((2 * Math.PI * toneBin * (i - N)) / N);
const tailToneResult = analyzeAudio(buffer([tailTone], sampleRate));
assert.ok(tailToneResult.pSib > -80, 'final complete STFT frame analysed');
assert.equal(tailToneResult.peakToLoudness, tailToneResult.crest, 'peakToLoudness preserves crest compatibility');

// 8. Pause-aware noise floor reliability.
const continuousLoud = new Float32Array(48000 * 2);
for (let i = 0; i < continuousLoud.length; i++) continuousLoud[i] = 0.18 * Math.sin((2 * Math.PI * 300 * i) / 48000);
const contRes = analyzeAudio(buffer([continuousLoud], 48000));
assert.equal(contRes.noiseFloorReliable, false, 'continuous loud audio without pauses marks noiseFloorReliable=false');

const pausedNoisy = new Float32Array(48000 * 2);
for (let i = 0; i < pausedNoisy.length; i++) {
  const isPause = i < 48000 * 0.6;
  pausedNoisy[i] = isPause
    ? 0.012 * Math.sin((2 * Math.PI * 1000 * i) / 48000) // ~ -41 dBFS pause noise
    : 0.25 * Math.sin((2 * Math.PI * 300 * i) / 48000);  // ~ -15 dBFS active speech
}
const pausedRes = analyzeAudio(buffer([pausedNoisy], 48000));
assert.equal(pausedRes.noiseFloorReliable, true, 'audio with clear pauses keeps noiseFloorReliable=true');

// 9. Surround caveat & precomputed waveform peaks.
const surround = analyzeAudio(buffer([mono, mono, mono]));
assert.ok(surround.channelCaveat, 'more than two channels exposes channelCaveat');
assert.ok(surround.waveform && surround.waveform.min.length >= 64, 'precomputed waveform peaks returned');

// 10. Mastering core: Look-Ahead Limiter, Loudness Trim, WAV encoder, and BGM Auto-Ducking.
const hotVoice = new Float32Array(48000);
for (let i = 0; i < hotVoice.length; i++) hotVoice[i] = 1.6 * Math.sin((2 * Math.PI * 440 * i) / 48000);
applyLookAheadLimiter([hotVoice], 48000, -1.0, 5, 50);
assert.ok(truePeak(hotVoice) <= -0.95, `Look-Ahead Limiter caps True Peak <= -1.0 dBTP (got ${truePeak(hotVoice).toFixed(2)})`);

const quietVoice = new Float32Array(48000);
for (let i = 0; i < quietVoice.length; i++) quietVoice[i] = 0.04 * Math.sin((2 * Math.PI * 350 * i) / 48000);
const exported = finalizeMasterAndEncode([quietVoice], 48000, {
  targetLufs: -14,
  ceilingDbtp: -1.0,
  applyLimiter: true,
  applyLoudnessTrim: true,
  bitDepth: 24
});
approx(exported.afterStats.kwRms, -14, 0.8, 'finalizeMasterAndEncode hits target LUFS');
assert.ok(exported.afterStats.tpDb <= -0.95, 'finalizeMasterAndEncode obeys True Peak ceiling');
const header = new TextDecoder().decode(new Uint8Array(exported.wavBuffer, 0, 12));
assert.equal(header, 'RIFF' + header.slice(4, 8) + 'WAVE', 'WAV header is valid RIFF/WAVE');
assert.equal(exported.wavBuffer.byteLength, 44 + 48000 * 3, '24-bit mono WAV byte length exact');

const wav16 = encodeWav([new Float32Array(100), new Float32Array(100)], 48000, 16);
assert.equal(wav16.byteLength, 44 + 100 * 2 * 2, '16-bit stereo WAV byte length exact');

// 11. Independent BGM WAV finishing across all 3 level modes ('keep', 'reference', 'bed').
function makeBgmStem(amp = 0.25) {
  const ch = new Float32Array(48000);
  for (let i = 0; i < ch.length; i++) ch[i] = amp * Math.sin((2 * Math.PI * 660 * i) / 48000);
  return [ch];
}
const origBgmLufs = integratedLoudness(makeBgmStem(0.25), 48000);

const bgmKeep = finalizeMasterAndEncode(makeBgmStem(0.25), 48000, {
  targetLufs: null,
  ceilingDbtp: -1.0,
  applyLimiter: true,
  applyLoudnessTrim: false,
  bitDepth: 24
});
approx(bgmKeep.afterStats.kwRms, origBgmLufs, 0.3, 'BGM keep mode preserves original loudness');
assert.ok(bgmKeep.afterStats.tpDb <= -0.95, 'BGM keep mode obeys True Peak ceiling');

const bgmRef = finalizeMasterAndEncode(makeBgmStem(0.25), 48000, {
  targetLufs: -14,
  ceilingDbtp: -1.0,
  applyLimiter: true,
  applyLoudnessTrim: true,
  bitDepth: 24
});
approx(bgmRef.afterStats.kwRms, -14, 0.6, 'BGM reference mode aligns to -14 LUFS');
assert.ok(bgmRef.afterStats.tpDb <= -0.95, 'BGM reference mode obeys True Peak ceiling');

const bgmBed = finalizeMasterAndEncode(makeBgmStem(0.25), 48000, {
  targetLufs: -31,
  ceilingDbtp: -1.0,
  applyLimiter: true,
  applyLoudnessTrim: true,
  bitDepth: 24
});
approx(bgmBed.afterStats.kwRms, -31, 0.6, 'BGM bed mode aligns to -31 LUFS dialogue bed level');
assert.ok(bgmBed.afterStats.tpDb <= -0.95, 'BGM bed mode obeys True Peak ceiling');

console.log(JSON.stringify({
  ok: true,
  fixtures: [
    'mono', 'identical-stereo', 'left-hot', 'anti-phase', 'short', 'zero',
    'pruned-true-peak-parity', 'pause-aware-noise-floor', 'lookahead-limiter',
    'master-wav-24bit-16bit', 'independent-bgm-level-modes'
  ]
}));
