import assert from 'node:assert/strict';
import {
  TRUE_PEAK_FIR_TAPS,
  analyzeAudio,
  analyzeSegmentSpread,
  integratedLoudness,
  loudnessRange,
  resolveProblemMarkers,
  truePeak
} from '../src/dsp/analysis-core.js';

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
  const n = ch.length;
  for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(ch[i]));
  const phases = [TRUE_PEAK_FIR_TAPS.h25, TRUE_PEAK_FIR_TAPS.h50, TRUE_PEAK_FIR_TAPS.h75];
  for (let i = 0; i < n - 1; i++) {
    for (const taps of phases) {
      let v = 0;
      for (let t = 0; t < 12; t++) {
        const idx = Math.max(0, Math.min(n - 1, i - 5 + t));
        v += taps[t] * ch[idx];
      }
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

// 10. Company -3.0 dBTP peak ceiling marker detection & dynamic target recalculation.
const companyPeakSignal = new Float32Array(48000 * 2);
for (let i = 0; i < companyPeakSignal.length; i++) {
  const inHotBurst = i >= 48000 * 0.5 && i < 48000 * 0.8;
  const amp = inHotBurst ? 0.84 : 0.25; // -1.51 dBFS in burst, -12 dBFS elsewhere
  companyPeakSignal[i] = amp * Math.sin((2 * Math.PI * 440 * i) / 48000);
}
const companyPeakRes = analyzeAudio(buffer([companyPeakSignal], 48000), null, { targetTp: -3.0 });
const peakMarkersAtMinus3 = companyPeakRes.markers.all.filter(m => m.type === 'peak');
assert.equal(peakMarkersAtMinus3.length, 1, 'company -3.0 dBTP ceiling flags -1.5 dBFS burst as peak marker');
assert.ok(peakMarkersAtMinus3[0].startSec >= 0.4 && peakMarkersAtMinus3[0].startSec <= 0.6, 'peak marker localizes burst timestamp');

const peakMarkersAtMinus1 = resolveProblemMarkers(companyPeakRes, -1.0).all.filter(m => m.type === 'peak');
assert.equal(peakMarkersAtMinus1.length, 0, 'switching target ceiling to -1.0 dBTP clears -1.5 dBFS peak marker');

// 11. Sibilance & noisy pause markers, clean audio zero-marker guarantee, top-5 cap & deep finiteness.
const sibBurst = new Float32Array(48000 * 2);
for (let i = 0; i < sibBurst.length; i++) {
  const inSib = i >= 48000 * 0.6 && i < 48000 * 0.9;
  sibBurst[i] = inSib
    ? 0.4 * Math.sin((2 * Math.PI * 6500 * i) / 48000)
    : 0.25 * Math.sin((2 * Math.PI * 300 * i) / 48000);
}
const sibRes = analyzeAudio(buffer([sibBurst], 48000), null, { targetTp: -3.0 });
assert.ok(sibRes.markers.all.some(m => m.type === 'sibilance'), 'sibilance burst creates sibilance waveform marker');

assert.ok(pausedRes.markers.all.some(m => m.type === 'noise'), 'noisy pause creates noise waveform marker');

const cleanAudio = new Float32Array(48000 * 2);
for (let i = 0; i < cleanAudio.length; i++) cleanAudio[i] = 0.2 * Math.sin((2 * Math.PI * 300 * i) / 48000);
const cleanRes = analyzeAudio(buffer([cleanAudio], 48000), null, { targetTp: -3.0 });
assert.equal(cleanRes.markers.all.length, 0, 'clean audio below -3.0 dBTP produces zero problem markers');

const multiSpike = new Float32Array(48000 * 10);
for (let i = 0; i < multiSpike.length; i++) {
  const sec = i / 48000;
  const inSpike = Math.abs(sec - Math.floor(sec) - 0.5) < 0.08;
  multiSpike[i] = (inSpike ? 0.85 : 0.15) * Math.sin((2 * Math.PI * 440 * i) / 48000);
}
const multiSpikeRes = analyzeAudio(buffer([multiSpike], 48000), null, { targetTp: -3.0 });
assert.ok(multiSpikeRes.markers.all.length >= 8, 'all separated peak spikes recorded in markers.all');
assert.equal(multiSpikeRes.markers.top.length, 5, 'quick-jump markers.top capped at 5 items');
assertFiniteDeep(multiSpikeRes, 'multi-spike-result');

function makeSineSignal(seconds, freqHz, amplitude, sampleRate = 48000, phase = 0) {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate + phase);
  }
  return out;
}

function makeSegmentedTone(segments, freqHz = 1000, sampleRate = 48000) {
  const total = segments.reduce((sum, [sec]) => sum + Math.round(sec * sampleRate), 0);
  const out = new Float32Array(total);
  let pos = 0;
  for (const [sec, peakDb] of segments) {
    const len = Math.round(sec * sampleRate);
    if (Number.isFinite(peakDb)) {
      const amp = Math.pow(10, peakDb / 20);
      for (let i = 0; i < len; i++) {
        out[pos + i] = amp * Math.sin((2 * Math.PI * freqHz * (pos + i)) / sampleRate);
      }
    }
    pos += len;
  }
  return out;
}

// 12. EBU Tech 3341 / ITU-R BS.1770-4: 1 kHz reference sine wave loudness (+/- 0.5 LU).
const ampMinus23Peak = Math.pow(10, -23 / 20);
const refStereo48 = makeSineSignal(5, 1000, ampMinus23Peak, 48000);
const lufsStereo48 = integratedLoudness([refStereo48, refStereo48], 48000);
approx(lufsStereo48, -23.0, 0.5, 'EBU 3341 stereo 1kHz -23 dBFS peak (48kHz)');
approx(analyzeAudio(buffer([refStereo48, refStereo48], 48000)).kwRms, lufsStereo48, 1e-9, 'analyzeAudio kwRms matches integratedLoudness');

const refStereo44 = makeSineSignal(5, 1000, ampMinus23Peak, 44100);
const lufsStereo44 = integratedLoudness([refStereo44, refStereo44], 44100);
approx(lufsStereo44, -23.0, 0.5, 'EBU 3341 stereo 1kHz -23 dBFS peak (44.1kHz)');

const refMonoRms = makeSineSignal(5, 1000, Math.SQRT2 * ampMinus23Peak, 48000);
const lufsMonoRms = integratedLoudness([refMonoRms], 48000);
approx(lufsMonoRms, -23.0, 0.5, 'EBU 3341 mono 1kHz -23 dBFS RMS (48kHz)');

const lufsMonoPeak = integratedLoudness([refStereo48], 48000);
approx(lufsMonoPeak, -26.0103, 0.5, 'EBU 3341 mono 1kHz -23 dBFS peak (48kHz)');

// 13. EBU Tech 3341 dual gating (-70 LUFS absolute / -10 LU relative).
const halfSilent = makeSegmentedTone([[10, -23], [10, -Infinity]]);
const lufsHalfSilent = integratedLoudness([halfSilent, halfSilent], 48000);
approx(lufsHalfSilent, lufsStereo48, 0.5, 'EBU 3341 -70 LUFS absolute gate excludes 50% pure silence');
assert.ok(lufsHalfSilent > -24.0, '50% silence must not pull integrated LUFS down toward -26');

const subGateTone = makeSineSignal(5, 1000, Math.pow(10, -75 / 20), 48000);
assert.equal(integratedLoudness([subGateTone, subGateTone], 48000), -70, 'signal below -70 LUFS returns gated floor');

const hiRefTone = makeSineSignal(10, 1000, Math.pow(10, -18 / 20), 48000);
const lufsHiRef = integratedLoudness([hiRefTone, hiRefTone], 48000);
const hiPlusQuietBg = makeSegmentedTone([[10, -18], [10, -33]]); // quiet tail is -15 dB below main section
const lufsRelativeGated = integratedLoudness([hiPlusQuietBg, hiPlusQuietBg], 48000);
approx(lufsRelativeGated, lufsHiRef, 0.5, 'EBU 3341 -10 LU relative gate excludes -15 dB quiet background');

// 14. EBU Tech 3341 / BS.1770-4 Inter-Sample True Peak (48kHz, 12kHz fs/4, 45deg phase -> 0.0 dBTP).
const isp48k12k = makeSineSignal(0.1, 12000, 1.0, 48000, Math.PI / 4);
const ispRes = analyzeAudio(buffer([isp48k12k], 48000), null, { targetTp: -3.0 });
approx(ispRes.smpPkDb, -3.0103, 0.02, 'fs/4 45deg full-scale sine sample peak near -3.01 dBFS');
approx(ispRes.tpDb, 0.0, 0.5, 'EBU 3341 4x polyphase FIR recovers 0.0 dBTP inter-sample peak');
assert.ok(ispRes.tpDb > ispRes.smpPkDb + 2.5, 'True Peak clearly exceeds Sample Peak on fs/4 45deg');
assert.ok(ispRes.markers.all.some(m => m.type === 'peak'), 'ISP exceeding -3.0 dBTP triggers peak marker despite -3.01 dBFS sample peak');

const dcConst = new Float32Array(256).fill(0.5);
approx(truePeak(dcConst), db(0.5), 0.001, '4x polyphase FIR preserves exact DC level at boundaries');

// 15. EBU Tech 3342 Loudness Range (LRA): 3s blocks, -70 LUFS / -20 LU dual gating, P95 - P10.
const lra10Seg = makeSegmentedTone([[10, -20], [10, -30]]);
const lra10Res = analyzeAudio(buffer([lra10Seg, lra10Seg], 48000));
approx(lra10Res.lra, 10.0, 1.0, 'EBU 3342 10 dB two-segment LRA');
approx(lra10Res.lra, loudnessRange([lra10Seg, lra10Seg], 48000), 1e-9, 'analyzeAudio lra matches loudnessRange export');

const lra10WithSilSeg = makeSegmentedTone([[5, -Infinity], [10, -20], [10, -30]]);
const lra10WithSilRes = analyzeAudio(buffer([lra10WithSilSeg, lra10WithSilSeg], 48000));
approx(lra10WithSilRes.lra, 10.0, 1.0, 'EBU 3342 silence excluded by -70 LUFS absolute gate');

const lra15Seg = makeSegmentedTone([[20, -20], [20, -35]]);
const lra15Val = loudnessRange([lra15Seg, lra15Seg], 48000);
approx(lra15Val, 15.0, 1.0, 'EBU 3342 15 dB two-segment LRA');

const lraConstVal = loudnessRange([refStereo48, refStereo48], 48000);
approx(lraConstVal, 0.0, 0.2, 'EBU 3342 constant 1kHz tone LRA near 0 LU');

const lraRelGatedSeg = makeSegmentedTone([[10, -18], [10, -28], [10, -48]]);
const lraRelGatedVal = loudnessRange([lraRelGatedSeg, lraRelGatedSeg], 48000);
assert.ok(lraRelGatedVal >= 9.0 && lraRelGatedVal <= 13.0, `EBU 3342 -20 LU relative gate bounds quiet -48 LUFS bed (got ${lraRelGatedVal})`);

// 16. Speech segment spread detection (10 dB multi-speaker/mic-distance variance triggers warning + markers; steady speech does not).
const spreadSpeech = makeSegmentedTone([[10, -28], [10, -18]]);
const spreadRes = analyzeAudio(buffer([spreadSpeech, spreadSpeech], 48000));
const standaloneSpread = analyzeSegmentSpread([spreadSpeech, spreadSpeech], 48000);
assert.ok(spreadRes.segmentSpreadLu >= 8.0, `10 dB segment variance triggers >= 8.0 LU spread (got ${spreadRes.segmentSpreadLu})`);
assert.equal(spreadRes.speechSegmentWarning, true, 'segment variance >= 8.0 LU activates speechSegmentWarning');
assert.equal(standaloneSpread.segmentSpreadLu, spreadRes.segmentSpreadLu, 'analyzeAudio matches standalone analyzeSegmentSpread');
assert.ok(spreadRes.speechSegments?.quietest && spreadRes.speechSegments?.loudest, 'exposes quietest and loudest segment windows');
assert.ok(spreadRes.speechSegments.quietest.startSec < 9.5, 'quietest segment points into the softer first half');
assert.ok(spreadRes.speechSegments.loudest.startSec >= 9.0, 'loudest segment points into the louder second half');
assert.ok(spreadRes.markers.all.some(m => m.type === 'quiet'), 'markers include quietest jump marker');
assert.ok(spreadRes.markers.all.some(m => m.type === 'loud'), 'markers include loudest jump marker');

const steadySpeech = makeSineSignal(10, 1000, Math.pow(10, -20 / 20), 48000);
const steadyRes = analyzeAudio(buffer([steadySpeech, steadySpeech], 48000));
assert.ok(steadyRes.segmentSpreadLu < 1.0, `steady speech spread stays low (got ${steadyRes.segmentSpreadLu})`);
assert.equal(steadyRes.speechSegmentWarning, false, 'steady speech must not trigger segment spread warning');
assert.ok(!steadyRes.markers.all.some(m => m.type === 'quiet' || m.type === 'loud'), 'steady speech creates zero segment spread markers');

const shortSpeech = makeSineSignal(2, 1000, Math.pow(10, -20 / 20), 48000);
assert.equal(analyzeSegmentSpread([shortSpeech, shortSpeech], 48000).speechSegmentWarning, false, 'short 2s clip does not false-trigger');

const round4 = v => Math.round(v * 10000) / 10000;

console.log(JSON.stringify({
  ok: true,
  fixtures: [
    'mono', 'identical-stereo', 'left-hot', 'anti-phase', 'short', 'zero',
    'pruned-true-peak-parity', 'pause-aware-noise-floor', 'surround-waveform',
    'company-minus-3dbtp-peak-markers', 'sibilance-noise-top5-markers',
    'ebu-3341-1khz-reference-loudness', 'ebu-3341-dual-gating',
    'ebu-3341-inter-sample-true-peak', 'ebu-3342-loudness-range',
    'speech-segment-spread-detection'
  ],
  conformance: {
    stereo1kMinus23_48k_lufs: round4(lufsStereo48),
    stereo1kMinus23_48k_errLu: round4(lufsStereo48 - (-23.0)),
    stereo1kMinus23_44k_lufs: round4(lufsStereo44),
    stereo1kMinus23_44k_errLu: round4(lufsStereo44 - (-23.0)),
    mono1kRmsMinus23_48k_lufs: round4(lufsMonoRms),
    mono1kRmsMinus23_48k_errLu: round4(lufsMonoRms - (-23.0)),
    mono1kPeakMinus23_48k_lufs: round4(lufsMonoPeak),
    mono1kPeakMinus23_48k_errLu: round4(lufsMonoPeak - (-26.0103)),
    gateHalfSilence_lufs: round4(lufsHalfSilent),
    gateHalfSilence_errLu: round4(lufsHalfSilent - lufsStereo48),
    gateRelMinus15dB_lufs: round4(lufsRelativeGated),
    gateRelMinus15dB_errLu: round4(lufsRelativeGated - lufsHiRef),
    isp12k45deg_smpPkDbfs: round4(ispRes.smpPkDb),
    isp12k45deg_tpDbtp: round4(ispRes.tpDb),
    isp12k45deg_errDbtp: round4(ispRes.tpDb - 0.0),
    lra10dB_lu: round4(lra10Res.lra),
    lra10dBWithSilence_lu: round4(lra10WithSilRes.lra),
    lra15dB_lu: round4(lra15Val),
    lraConst_lu: round4(lraConstVal),
    lraRelGated_lu: round4(lraRelGatedVal),
    speechSpread10dB_lu: spreadRes.segmentSpreadLu,
    steadySpeechSpread_lu: steadyRes.segmentSpreadLu
  }
}));
