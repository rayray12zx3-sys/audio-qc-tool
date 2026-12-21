import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_UPDATED_AT,
  APP_VERSION,
  BGM_CHAIN_ORDER,
  CALIBRATION_LOG_KEY,
  CALIBRATION_LOG_MAX,
  DEFAULT_PLATFORM_KEY,
  DEFAULT_QC_MODE,
  DENOISE_FOCUS_BUTTONS,
  PLATFORM_PRESETS,
  PR_V26_LIMITS,
  QC_MODES,
  SAFE_MODE_CAPS,
  VOICE_CHAIN_ORDER
} from '../src/config.js';
import {
  appendCalibrationEntry,
  buildCalibrationEntry,
  clearCalibrationLog,
  computeCalibrationStats,
  deleteCalibrationEntry,
  formatCalibrationMarkdown,
  loadCalibrationLog,
  serializeCalibrationJson
} from '../src/rules/calibration-log.js';
import {
  bgmFlags,
  buildBgmChain,
  buildEssentialSoundDuckPlan,
  buildReportData,
  buildTrackReport,
  buildVoiceChain,
  diagCommon,
  diagVoice,
  evaluateDeliveryQc,
  formatEffectCopyText,
  formatReportText,
  makeTestAnalysis,
  voiceFlags
} from '../src/rules/engine.js';
import { escapeHtml } from '../src/ui/renderers.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageData = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

// 1. Entry HTML & version metadata consistency
assert.ok(indexHtml.includes('href="styles.css"'), 'index.html references styles.css');
assert.ok(indexHtml.includes('type="module" src="./src/main.js"'), 'index.html loads ES module src/main.js');
assert.equal(packageData.version, APP_VERSION, 'package.json version matches APP_VERSION');
assert.equal(APP_VERSION, '0.7.2', 'APP_VERSION is 0.7.2');
assert.equal(DEFAULT_PLATFORM_KEY, 'company_loud', 'default preset is company_loud');
assert.equal(DEFAULT_QC_MODE, 'mix', 'default Step 3 QC mode is mix');
assert.equal(CALIBRATION_LOG_KEY, 'audio_qc_calibration_log_v1');
assert.equal(CALIBRATION_LOG_MAX, 50);
assert.equal(PLATFORM_PRESETS.company_loud.targetLufs, -14);
assert.equal(PLATFORM_PRESETS.company_loud.targetTp, -3.0);
assert.equal(PLATFORM_PRESETS.company_natural.targetLufs, -16);
assert.equal(PLATFORM_PRESETS.company_natural.targetTp, -3.0);

// 2. Core subtraction verified in index.html & collapsed details defaults + Step 3 QC & calibration log tokens
const removedIds = [
  'export-voice', 'export-bgm', 'export-mix', 'bitDepthSel', 'bgmLevelModeSel',
  'verify-voice', 'verify-bgm', 'prog-export-voice', 'prog-export-bgm',
  'reset-voice', 'reset-bgm', 'reset-mix', 'ab-btn', 'fx-range', 'fx-enable-cb',
  'issues/new'
];
removedIds.forEach(token => {
  assert.ok(!indexHtml.includes(token), `removed/forbidden token "${token}" must not appear in index.html`);
});
[
  'company_loud', 'company_natural', 'customDetails', 'essentialSoundDetails',
  'bgmStepGuard', 'wf-markers-voice', 'wf-markers-bgm', 'play-voice', 'loop-voice',
  'qcSection', 'qcModeSel', 'drop-qc', 'qcLights', 'qcRemediation', 'qcCompare',
  'wf-markers-qc', 'play-qc', 'loop-qc',
  'calSection', 'calNoteInput', 'calSaveBtn', 'calStats', 'calCopyMdBtn', 'calExportJsonBtn', 'calClearBtn', 'calList'
].forEach(token => {
  assert.ok(indexHtml.includes(token), `v0.7.2 token "${token}" present in index.html`);
});
assert.ok(!/<details[^>]*id="customDetails"[^>]*\bopen\b/.test(indexHtml), 'customDetails collapsed by default');
assert.ok(!/<details[^>]*id="essentialSoundDetails"[^>]*\bopen\b/.test(indexHtml), 'essentialSoundDetails collapsed by default');

function makeState({ voice = null, bgm = null, settings = {} } = {}) {
  return {
    settings: {
      platform: PLATFORM_PRESETS.company_loud,
      outFmt: 'wav',
      duckType: 'vlog',
      ...settings
    },
    tracks: {
      voice: voice ? { filename: 'voice.wav', analysis: voice } : null,
      bgm: bgm ? { filename: 'bgm.wav', analysis: bgm } : null
    }
  };
}

// 3. Canonical PR Audio Track Mixer order & 1:1 PR v26 parameter mapping
const noisySibilantVoice = makeTestAnalysis({
  kwRms: -22,
  tpDb: -12,
  noiseFloor: -44,
  noiseFloorReliable: true,
  snr: 22,
  peakToLoudness: 20,
  crest: 20,
  lra: 24,
  bands: { rumble: 0.12, lowMid: 0.24, presence: 0.015, sibilance: 0.14 }
});
const voiceChain = buildVoiceChain(noisySibilantVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.deepEqual(
  voiceChain.effects.map(e => e.id),
  VOICE_CHAIN_ORDER.map(n => n.id),
  'buildVoiceChain matches VOICE_CHAIN_ORDER 1:1'
);

const agFx = voiceChain.effects.find(e => e.id === 'audiogain');
const dnFx = voiceChain.effects.find(e => e.id === 'denoise');
const deFx = voiceChain.effects.find(e => e.id === 'deesser');
const dyFx = voiceChain.effects.find(e => e.id === 'dynamics');
const eqFx = voiceChain.effects.find(e => e.id === 'eq');
const limFx = voiceChain.effects.find(e => e.id === 'limiter');

assert.ok(agFx.params.some(p => p.name === 'Adjust Gain by'), 'Audio Gain lists Adjust Gain by');
assert.equal(dnFx.params.find(p => p.name === 'Output Noise Only')?.value, 'False', 'DeNoise explicitly sets Output Noise Only False');
assert.ok(dnFx.params.find(p => p.name === 'Processing Focus')?.value.includes('第 '), 'DeNoise labels PR v26 focus button index');
assert.equal(deFx.params.find(p => p.name === 'Mode')?.value, 'Multiband', 'DeEsser defaults to Multiband in PR v26');
assert.ok(['Mode', 'Threshold', 'Center Frequency', 'Bandwidth'].every(k => deFx.params.some(p => p.name === k)), 'DeEsser lists all PR fields');

// Dynamics parameter order must match PR Dynamics UI
const dynNames = dyFx.params.map(p => p.name);
const expectedDynPrefix = ['Compressor', 'Threshold', 'Ratio', 'Attack', 'Release', 'MakeUp'];
assert.deepEqual(dynNames.slice(0, expectedDynPrefix.length), expectedDynPrefix, 'Dynamics parameters follow exact PR UI order');
assert.ok(dyFx.params[0].value.includes('勾選'), 'Dynamics explicitly indicates Compressor checkbox');

assert.ok(eqFx.params.some(p => p.name.startsWith('HP')) && eqFx.params.some(p => p.name.startsWith('Band')), 'Parametric EQ lists HP and Bands');
assert.ok(eqFx.params.some(p => p.name === 'Gain（左側總增益）'), 'Parametric EQ labels Gain（左側總增益）');
assert.ok(!eqFx.params.some(p => p.name === 'Master Gain'), 'Master Gain renamed to Gain（左側總增益）');
assert.equal(limFx.params.find(p => p.name === 'Maximum Amplitude')?.value, '-3.3 dB', 'Hard Limiter Maximum Amplitude locks to -3.3 dB (with 0.3 dB inter-sample margin)');
assert.equal(limFx.params.find(p => p.name === 'Look-Ahead Time')?.value, '7 ms', 'Hard Limiter Look-Ahead Time defaults to 7 ms');
assert.equal(limFx.params.find(p => p.name === 'Release Time')?.value, '100 ms', 'Hard Limiter Release Time defaults to 100 ms');

// 4. DeEsser threshold shifts with Audio Gain
const quietSibilant = makeTestAnalysis({ kwRms: -24, tpDb: -14, bands: { sibilance: 0.14 } });
const sibChain = buildVoiceChain(quietSibilant, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.equal(
  sibChain.effects.find(e => e.id === 'deesser').params.find(p => p.name === 'Threshold')?.value,
  '-20 dB',
  'DeEsser threshold tracks post-Audio-Gain level (-14 - 6 = -20 dB)'
);

// 5. Pause-aware noise floor & anti-phase protection
const noPauseAudio = makeTestAnalysis({ noiseFloor: -24, noiseFloorReliable: false, snr: 8 });
assert.equal(voiceFlags(noPauseAudio).denoise, false, 'continuous speech without pauses suppresses DeNoise');

const antiPhase = makeTestAnalysis({
  stereo: { corr: -0.8, width: 0.9 },
  bands: { vocalOverlap: 0.8, lowMid: 0.8, mid: 0.8, sibilance: 0.2 }
});
const antiVoiceFlags = voiceFlags(antiPhase);
assert.equal(antiVoiceFlags.denoise, false);
assert.equal(antiVoiceFlags.eq, false);
assert.equal(antiVoiceFlags.deesser, false);
const antiBgmFlags = bgmFlags(antiPhase);
assert.equal(antiBgmFlags.bgmeq, false);
assert.equal(antiBgmFlags.bgmdyn, false);

// 6. Two-step workflow: BGM without Step 1 safe fallback vs BGM with Step 1 locked baseline & cross-track masking
const clashRatio = Array.from({ length: 30 }, (_, i) => (i >= 18 && i <= 22 ? 0.14 : 0.01));
const voiceClash = makeTestAnalysis({ kwRms: -18, specRatio: clashRatio });
const bgmClash = makeTestAnalysis({ kwRms: -12, specRatio: clashRatio, bands: { vocalOverlap: 0.45, mid: 0.35 } });

const bgmSolo = buildBgmChain(bgmClash, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' }, null);
assert.equal(bgmSolo.hasVoiceBaseline, false, 'BGM without Voice handles missing Step 1 safely');
assert.deepEqual(bgmSolo.effects.map(e => e.id), BGM_CHAIN_ORDER.map(n => n.id));

const bgmPaired = buildBgmChain(bgmClash, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' }, voiceClash);
assert.equal(bgmPaired.hasVoiceBaseline, true, 'BGM with Step 1 Voice locks baseline');
assert.ok(bgmPaired.faderPlan.bgmEffectCompDb > 0, 'BGM paired with Voice includes positive EQ/Dynamics loss compensation');
assert.equal(
  bgmPaired.faderPlan.dialogueFaderDb,
  Number((-19 + bgmPaired.faderPlan.bgmEffectCompDb).toFixed(1)),
  'BGM Track Fader drops -12 LUFS track to -31 LUFS bed plus EQ/Dynamics compensation'
);
assert.equal(bgmPaired.effects.find(e => e.id === 'bgmeq').confidence, '中高', 'cross-track comparison upgrades Parametric EQ confidence');

// 7. Real-time target recalculation across company_loud, company_natural, youtube, custom, and lossy outFmt
const cappedVoice = makeTestAnalysis({ kwRms: -20, tpDb: -6 });
const loudRes = buildVoiceChain(cappedVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
const natRes = buildVoiceChain(cappedVoice, { platform: PLATFORM_PRESETS.company_natural, outFmt: 'wav' });
const ytRes = buildVoiceChain(cappedVoice, { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' });
const lossyCustomRes = buildVoiceChain(cappedVoice, {
  platform: { key: 'custom', label: '進階自訂', targetLufs: -12, targetTp: 0 },
  outFmt: 'lossy'
});

assert.equal(loudRes.effectiveSettings.clipGainDb, 2, 'company_loud (-3.0 dBTP) caps Audio Gain at +2.0 dB from -6 dBTP');
assert.equal(loudRes.effectiveSettings.dynamics.makeUpDb, 6.2, 'company_loud adds +2.2 dB EQ/Dynamics loss compensation onto +4.0 dB residual MakeUp');
assert.equal(loudRes.effectiveSettings.limiter.ceilingDbtp, -3.3);

assert.equal(natRes.effectiveSettings.clipGainDb, 2);
assert.equal(natRes.effectiveSettings.dynamics.makeUpDb, 4.2, 'company_natural (-16 LUFS) lowers Compressor MakeUp to +4.2 dB (+2.0 residual + 2.2 comp)');
assert.equal(ytRes.effectiveSettings.clipGainDb, 4, 'youtube (-1.0 dBTP) relaxes Audio Gain cap to +4.0 dB');
assert.equal(ytRes.effectiveSettings.limiter.ceilingDbtp, -1.3);
assert.equal(lossyCustomRes.effectiveSettings.limiter.ceilingDbtp, -1.3, 'lossy format caps custom 0 dBTP at -1.0 dBTP minus 0.3 dB limiter margin');

const bgmNat = buildBgmChain(bgmClash, { platform: PLATFORM_PRESETS.company_natural, duckType: 'vlog' }, voiceClash);
assert.equal(bgmNat.faderPlan.dialogueFaderDb, Number((bgmPaired.faderPlan.dialogueFaderDb - 2).toFixed(1)), 'switching to company_natural (-16 LUFS) recalculates BGM Track Fader by -2.0 dB');

// 8. Mandatory plain-language reason rule: effect why, param notes, and skipped skipReason must never be empty
const cleanVoiceChain = buildVoiceChain(makeTestAnalysis({ kwRms: -14.1, tpDb: -8, lra: 6 }), {
  platform: PLATFORM_PRESETS.company_loud,
  outFmt: 'wav'
});
const duckPlan = buildEssentialSoundDuckPlan(voiceClash, bgmClash, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' });
const chainsToAudit = [
  ...voiceChain.effects,
  ...cleanVoiceChain.effects,
  ...bgmPaired.effects,
  ...duckPlan.effects
];
for (const fx of chainsToAudit) {
  assert.ok(typeof fx.why === 'string' && fx.why.trim().length >= 8, `${fx.id} must have non-empty effect-level reason`);
  if (!fx.enabled) {
    assert.ok(typeof fx.skipReason === 'string' && fx.skipReason.trim().length >= 8, `skipped ${fx.id} must have non-empty skipReason`);
  } else {
    assert.ok(fx.params.length > 0, `enabled ${fx.id} must expose PR parameters`);
    for (const p of fx.params) {
      assert.ok(typeof p.note === 'string' && p.note.trim().length >= 10, `param ${fx.id}.${p.name} must have concrete plain-language reason`);
    }
  }
}

// 9. Continuous EQ / Dynamics monotonicity
const flatLowMidRatio = Array.from({ length: 30 }, (_, i) => (i >= 10 && i <= 13 ? 0.08 : 0.02));
const spikyLowMidRatio = Array.from({ length: 30 }, (_, i) => (i === 12 ? 0.28 : i >= 10 && i <= 13 ? 0.01 : 0.02));
const mildMudChain = buildVoiceChain(
  makeTestAnalysis({ bands: { lowMid: 0.21, presence: 0.024, sibilance: 0.02 }, specRatio: flatLowMidRatio }),
  { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' }
);
const severeMudChain = buildVoiceChain(
  makeTestAnalysis({ bands: { lowMid: 0.36, presence: 0.008, sibilance: 0.02 }, specRatio: spikyLowMidRatio }),
  { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' }
);
assert.ok(severeMudChain.effectiveSettings.eq.mudGainDb < mildMudChain.effectiveSettings.eq.mudGainDb);
assert.ok(severeMudChain.effectiveSettings.eq.mudQ > mildMudChain.effectiveSettings.eq.mudQ);
assert.ok(severeMudChain.effectiveSettings.eq.presGainDb > mildMudChain.effectiveSettings.eq.presGainDb);

// 10. Copy & checklist formatting + Essential Sound mutual-exclusion warning + HTML escaping
const singleFxText = formatEffectCopyText(dyFx, 'Track 1 人聲');
assert.ok(singleFxText.includes('Slot 3 · Dynamics') && singleFxText.includes('Compressor: 勾選啟用'), 'single-effect copy text includes slot and PR params');

const fullState = makeState({ voice: noisySibilantVoice, bgm: bgmClash });
const reportData = buildReportData(fullState);
assert.equal(reportData.meta.appVersion, APP_VERSION);
assert.equal(reportData.meta.appUpdatedAt, APP_UPDATED_AT);
const reportText = formatReportText(fullState);
assert.ok(reportText.includes('Premiere Pro Audio Track Mixer 設定清單'));
assert.ok(reportText.includes(`工具版本：v${APP_VERSION} · 更新 ${APP_UPDATED_AT}`));
assert.ok(reportText.includes('與 Audio Track Mixer 手動拉低 Track Fader 二選一，切勿重複套用'));

const nearPeak = diagCommon(makeTestAnalysis({ smpPkDb: -0.2, tpDb: -0.1, nearPeakCount: 7 }));
assert.ok(nearPeak.some(d => d.title === '接近滿刻度（削波風險）'));
assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');

// 11. PR v26 Extreme Boundary Stress Suite
function inRange(val, min, max, label) {
  assert.ok(Number.isFinite(val) && val >= min && val <= max, `${label}: ${val} must be in [${min}, ${max}]`);
}

function parseFirstNum(str, label) {
  const m = String(str).match(/[+-]?\d+(?:\.\d+)?/);
  assert.ok(m, `${label}: numeric value expected in "${str}"`);
  return Number(m[0]);
}

function assertVoiceWithinPrV26Limits(chain, label) {
  const s = chain.effectiveSettings;
  inRange(s.clipGainDb, PR_V26_LIMITS.audioGain.minDb, PR_V26_LIMITS.audioGain.maxDb, `${label}.clipGainDb`);

  inRange(s.denoise.amountPct, PR_V26_LIMITS.denoise.amountMinPct, PR_V26_LIMITS.denoise.amountMaxPct, `${label}.denoise.amount`);
  inRange(s.denoise.gainDb, PR_V26_LIMITS.denoise.gainMinDb, PR_V26_LIMITS.denoise.gainMaxDb, `${label}.denoise.gain`);

  assert.equal(s.deesser.mode, 'Multiband', `${label}.deesser.mode must be Multiband`);
  inRange(s.deesser.thresholdDb, PR_V26_LIMITS.deesser.thresholdMinDb, PR_V26_LIMITS.deesser.thresholdMaxDb, `${label}.deesser.threshold`);
  inRange(s.deesser.freqHz, PR_V26_LIMITS.deesser.freqMinHz, PR_V26_LIMITS.deesser.freqMaxHz, `${label}.deesser.freq`);
  inRange(s.deesser.bandwidthHz, PR_V26_LIMITS.deesser.bandwidthMinHz, PR_V26_LIMITS.deesser.bandwidthMaxHz, `${label}.deesser.bandwidth`);

  inRange(s.dynamics.thresholdDb, PR_V26_LIMITS.dynamics.thresholdMinDb, PR_V26_LIMITS.dynamics.thresholdMaxDb, `${label}.dyn.threshold`);
  inRange(s.dynamics.ratio, PR_V26_LIMITS.dynamics.ratioMin, PR_V26_LIMITS.dynamics.ratioMax, `${label}.dyn.ratio`);
  inRange(s.dynamics.attackMs, 3, PR_V26_LIMITS.dynamics.attackMaxMs, `${label}.dyn.attack`);
  inRange(s.dynamics.releaseMs, PR_V26_LIMITS.dynamics.releaseMinMs, PR_V26_LIMITS.dynamics.releaseMaxMs, `${label}.dyn.release`);
  inRange(s.dynamics.makeUpDb, PR_V26_LIMITS.dynamics.makeUpMinDb, PR_V26_LIMITS.dynamics.makeUpMaxDb, `${label}.dyn.makeUp`);

  if (s.eq.hpFreqHz > 0) {
    inRange(s.eq.hpFreqHz, PR_V26_LIMITS.parametricEq.freqMinHz, PR_V26_LIMITS.parametricEq.freqMaxHz, `${label}.eq.hpFreq`);
  }
  assert.ok(PR_V26_LIMITS.parametricEq.hpSlopes.includes(s.eq.hpSlopeDb), `${label}.eq.hpSlope valid`);
  inRange(s.eq.mudFreqHz, PR_V26_LIMITS.parametricEq.freqMinHz, PR_V26_LIMITS.parametricEq.freqMaxHz, `${label}.eq.mudFreq`);
  inRange(s.eq.mudGainDb, PR_V26_LIMITS.parametricEq.gainMinDb, PR_V26_LIMITS.parametricEq.gainMaxDb, `${label}.eq.mudGain`);
  inRange(s.eq.mudQ, PR_V26_LIMITS.parametricEq.qMin, PR_V26_LIMITS.parametricEq.qMax, `${label}.eq.mudQ`);
  inRange(s.eq.presFreqHz, PR_V26_LIMITS.parametricEq.freqMinHz, PR_V26_LIMITS.parametricEq.freqMaxHz, `${label}.eq.presFreq`);
  inRange(s.eq.presGainDb, PR_V26_LIMITS.parametricEq.gainMinDb, PR_V26_LIMITS.parametricEq.gainMaxDb, `${label}.eq.presGain`);
  inRange(s.eq.presQ, PR_V26_LIMITS.parametricEq.qMin, PR_V26_LIMITS.parametricEq.qMax, `${label}.eq.presQ`);
  inRange(s.eq.airFreqHz, PR_V26_LIMITS.parametricEq.freqMinHz, PR_V26_LIMITS.parametricEq.freqMaxHz, `${label}.eq.airFreq`);
  inRange(s.eq.airGainDb, PR_V26_LIMITS.parametricEq.gainMinDb, PR_V26_LIMITS.parametricEq.gainMaxDb, `${label}.eq.airGain`);
  inRange(s.eq.masterGainDb, PR_V26_LIMITS.parametricEq.masterGainMinDb, PR_V26_LIMITS.parametricEq.masterGainMaxDb, `${label}.eq.masterGain`);

  inRange(s.limiter.ceilingDbtp, PR_V26_LIMITS.hardLimiter.maxAmpMinDb, PR_V26_LIMITS.hardLimiter.maxAmpMaxDb, `${label}.lim.maxAmp`);
  inRange(s.limiter.inputBoostDb, PR_V26_LIMITS.hardLimiter.inputBoostMinDb, PR_V26_LIMITS.hardLimiter.inputBoostMaxDb, `${label}.lim.inputBoost`);
  inRange(s.limiter.lookAheadMs, PR_V26_LIMITS.hardLimiter.lookAheadMinMs, PR_V26_LIMITS.hardLimiter.lookAheadMaxMs, `${label}.lim.lookAhead`);
  inRange(s.limiter.releaseMs, PR_V26_LIMITS.hardLimiter.releaseMinMs, PR_V26_LIMITS.hardLimiter.releaseMaxMs, `${label}.lim.release`);

  // Also verify formatted table rows never emit invalid field names or out-of-bound strings
  const fxById = Object.fromEntries(chain.effects.map(e => [e.id, e]));
  if (fxById.eq.enabled) {
    assert.ok(fxById.eq.params.some(p => p.name === 'Gain（左側總增益）'), `${label}: EQ must use Gain（左側總增益）`);
    assert.ok(!fxById.eq.params.some(p => p.name === 'Master Gain'), `${label}: EQ must not use Master Gain`);
    const hBand = fxById.eq.params.find(p => p.name === 'H（High Shelf）');
    if (hBand) {
      assert.ok(!/\bQ\b|Width/i.test(hBand.value), `${label}: H band must not list Q or Width`);
    }
  }
  if (fxById.dynamics.enabled) {
    const mkRow = fxById.dynamics.params.find(p => p.name === 'MakeUp');
    assert.ok(parseFirstNum(mkRow.value, `${label}.MakeUp`) >= 0, `${label}: Dynamics MakeUp must never be negative`);
  }
  const lookRow = fxById.limiter.params.find(p => p.name === 'Look-Ahead Time');
  assert.ok(lookRow, `${label}: Hard Limiter must list Look-Ahead Time`);
  inRange(parseFirstNum(lookRow.value, `${label}.LookAhead`), PR_V26_LIMITS.hardLimiter.lookAheadMinMs, PR_V26_LIMITS.hardLimiter.lookAheadMaxMs, `${label}.LookAheadStr`);
}

function assertBgmWithinPrV26Limits(chain, label) {
  const s = chain.effectiveSettings;
  assert.ok(s.fader.dialogueFaderDb <= PR_V26_LIMITS.trackFader.maxDb, `${label}.dialogueFaderDb <= 15`);
  assert.ok(s.fader.noSpeechFaderDb <= PR_V26_LIMITS.trackFader.maxDb, `${label}.noSpeechFaderDb <= 15`);
  inRange(s.bgmdyn.thresholdDb, PR_V26_LIMITS.dynamics.thresholdMinDb, PR_V26_LIMITS.dynamics.thresholdMaxDb, `${label}.bgmdyn.threshold`);
  inRange(s.bgmdyn.ratio, PR_V26_LIMITS.dynamics.ratioMin, PR_V26_LIMITS.dynamics.ratioMax, `${label}.bgmdyn.ratio`);
  inRange(s.bgmdyn.attackMs, 3, PR_V26_LIMITS.dynamics.attackMaxMs, `${label}.bgmdyn.attack`);
  inRange(s.bgmdyn.releaseMs, PR_V26_LIMITS.dynamics.releaseMinMs, PR_V26_LIMITS.dynamics.releaseMaxMs, `${label}.bgmdyn.release`);
  inRange(s.bgmdyn.makeUpDb, PR_V26_LIMITS.dynamics.makeUpMinDb, PR_V26_LIMITS.dynamics.makeUpMaxDb, `${label}.bgmdyn.makeUp`);
  inRange(s.bgmeq.masterGainDb, PR_V26_LIMITS.parametricEq.masterGainMinDb, PR_V26_LIMITS.parametricEq.masterGainMaxDb, `${label}.bgmeq.masterGain`);
  assert.ok(PR_V26_LIMITS.parametricEq.hpSlopes.includes(s.bgmeq.hpSlopeDb), `${label}.bgmeq.hpSlope valid`);

  const eqFx = chain.effects.find(e => e.id === 'bgmeq');
  if (eqFx.enabled) {
    assert.ok(eqFx.params.some(p => p.name === 'Gain（左側總增益）'), `${label}: BGM EQ must use Gain（左側總增益）`);
  }
}

const extremeCases = [
  {
    name: 'ultra-quiet-clean',
    voice: makeTestAnalysis({
      kwRms: -50, tpDb: -35, smpPkDb: -36, noiseFloor: -72, snr: 36,
      peakToLoudness: 15, crest: 15, lra: 12,
      bands: { rumble: 0.14, lowMid: 0.32, presence: 0.004, sibilance: 0.01 },
      sfm8k: 0.10, pSib: -25
    }),
    settings: { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' }
  },
  {
    name: 'ultra-quiet-spiky-50lufs',
    voice: makeTestAnalysis({
      kwRms: -50, tpDb: -5, smpPkDb: -5.5, noiseFloor: -35, snr: 20,
      peakToLoudness: 45, crest: 45, lra: 40,
      bands: { rumble: 0.25, lowMid: 0.4, presence: 0.005, sibilance: 0.35, hiss: 0.2, pkSibilance: 18000 }
    }),
    settings: { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' }
  },
  {
    name: 'ultra-loud-clipping',
    voice: makeTestAnalysis({
      kwRms: -4, tpDb: 1.0, smpPkDb: 0.0, nearPeakCount: 500, noiseFloor: -20, snr: 16,
      peakToLoudness: 5, crest: 5, lra: 35,
      bands: { sibilance: 0.32, pkSibilance: 100, hiss: 0.18 }
    }),
    settings: { platform: PLATFORM_PRESETS.company_loud, outFmt: 'lossy' }
  },
  {
    name: 'extreme-dynamics-plr50-lra50',
    voice: makeTestAnalysis({
      kwRms: -26, tpDb: -1, peakToLoudness: 50, crest: 50, lra: 50,
      noiseFloor: -48, snr: 24, silentRatio: 0.6
    }),
    settings: { platform: PLATFORM_PRESETS.company_natural, outFmt: 'wav' }
  },
  {
    name: 'extreme-custom-ceiling',
    voice: makeTestAnalysis({ kwRms: -18, tpDb: -2, bands: { rumble: 0.2, presence: 0.01, sibilance: 0.01 }, noiseFloor: -68, sfm8k: 0.12 }),
    settings: { platform: { key: 'custom', label: '極端自訂', targetLufs: 0, targetTp: -120 }, outFmt: 'wav' }
  }
];

extremeCases.forEach(tc => {
  const ch = buildVoiceChain(tc.voice, tc.settings);
  assertVoiceWithinPrV26Limits(ch, tc.name);
});

// Verify ultra-quiet prioritizes Audio Gain rather than dumping +35 dB into Dynamics MakeUp
const ultraQuietSpiky = buildVoiceChain(extremeCases[1].voice, extremeCases[1].settings);
assert.ok(ultraQuietSpiky.effectiveSettings.clipGainDb >= 20, 'ultra-quiet -50 LUFS prioritizes Audio Gain for main loudness gap');
assert.ok(ultraQuietSpiky.effectiveSettings.dynamics.makeUpDb <= 24, 'MakeUp stays within PR v26 24 dB limit');

// Verify ultra-loud keeps Dynamics MakeUp non-negative
const ultraLoudChain = buildVoiceChain(extremeCases[2].voice, extremeCases[2].settings);
assert.ok(ultraLoudChain.effectiveSettings.clipGainDb < 0, 'ultra-loud attenuates via Audio Gain');
assert.equal(ultraLoudChain.effectiveSettings.dynamics.baseMakeUpDb, 0, 'residual MakeUp never goes negative');
assert.ok(
  ultraLoudChain.effectiveSettings.dynamics.makeUpDb >= 0 && ultraLoudChain.effectiveSettings.dynamics.makeUpDb <= PR_V26_LIMITS.dynamics.makeUpMaxDb,
  'calibrated MakeUp remains within PR v26 limits (0-24 dB)'
);

// Verify DeEsser mode note references Broadband comparison and all 5 DeNoise focus buttons map cleanly
const focusFixtures = [
  { expected: DENOISE_FOCUS_BUTTONS.all, bands: { rumble: 0.02, mid: 0.20, hiss: 0.02 } },
  { expected: DENOISE_FOCUS_BUTTONS.lower, bands: { rumble: 0.14, mid: 0.20, hiss: 0.02 } },
  { expected: DENOISE_FOCUS_BUTTONS.mid, bands: { rumble: 0.02, mid: 0.55, hiss: 0.01 } },
  { expected: DENOISE_FOCUS_BUTTONS.both, bands: { rumble: 0.14, mid: 0.20, hiss: 0.14 } },
  { expected: DENOISE_FOCUS_BUTTONS.higher, bands: { rumble: 0.02, mid: 0.20, hiss: 0.14 } }
];
focusFixtures.forEach((fx, idx) => {
  const ch = buildVoiceChain(makeTestAnalysis({ noiseFloor: -10, noiseFloorReliable: true, snr: 12, bands: fx.bands }), {
    platform: PLATFORM_PRESETS.company_loud,
    outFmt: 'wav'
  });
  assertVoiceWithinPrV26Limits(ch, `denoise-focus-${idx}`);
  assert.equal(ch.effectiveSettings.denoise.focus, fx.expected, `DeNoise focus matches PR v26 icon button #${idx + 1}`);
});

// Verify extreme BGM (-55 LUFS -> Track Fader capped at +15.0 dB with Audio Gain overflow guidance)
const extremeQuietBgm = makeTestAnalysis({
  kwRms: -55, tpDb: -32, lra: 40, actRms: -52,
  bands: { rumble: 0.20, lowMid: 0.35, mid: 0.30, vocalOverlap: 0.50 },
  specRatio: clashRatio
});
const extremeQuietBgmChain = buildBgmChain(extremeQuietBgm, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' }, voiceClash);
assertBgmWithinPrV26Limits(extremeQuietBgmChain, 'extreme-quiet-bgm');
assert.equal(extremeQuietBgmChain.faderPlan.dialogueFaderDb, 15, 'BGM dialogue Track Fader hard-capped at +15.0 dB');
assert.equal(extremeQuietBgmChain.faderPlan.noSpeechFaderDb, 15, 'BGM no-speech Track Fader hard-capped at +15.0 dB');
assert.ok(extremeQuietBgmChain.faderPlan.dialogueOverflowDb > 0, 'BGM overflow dB calculated when raw fader > +15 dB');
const bgmFaderParams = extremeQuietBgmChain.effects.find(e => e.id === 'fader').params;
assert.ok(
  bgmFaderParams.some(p => p.note.includes('剩餘 +') && p.note.includes('請改用右鍵 Audio Gain 補足')),
  'BGM Track Fader overflow note instructs using Audio Gain for remaining gain'
);

const extremeLoudBgm = makeTestAnalysis({
  kwRms: -4, tpDb: 1.0, lra: 45, actRms: -2,
  bands: { rumble: 0.25, lowMid: 0.40, mid: 0.35, vocalOverlap: 0.55 },
  specRatio: clashRatio
});
assertBgmWithinPrV26Limits(
  buildBgmChain(extremeLoudBgm, { platform: PLATFORM_PRESETS.company_natural, duckType: 'podcast' }, voiceClash),
  'extreme-loud-bgm'
);

// 12. Check 12: Safe Mode Guardrails & strict prohibition of black-box AI recommendations
const severeNoisyMuddyVoice = makeTestAnalysis({
  kwRms: -28,
  tpDb: -4,
  smpPkDb: -4.2,
  noiseFloor: -36, // > -42 dBFS severe noise
  noiseFloorReliable: true,
  snr: 12,
  peakToLoudness: 32,
  crest: 32,
  lra: 28,
  bands: { rumble: 0.16, lowMid: 0.42, presence: 0.002, sibilance: 0.02, hiss: 0.12 },
  sfm8k: 0.08,
  pSib: -20
});
const safeVoiceChain = buildVoiceChain(severeNoisyMuddyVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assertVoiceWithinPrV26Limits(safeVoiceChain, 'safe-mode-severe-noise');
assert.ok(safeVoiceChain.effectiveSettings.denoise.amountPct <= SAFE_MODE_CAPS.denoiseMaxPct, 'DeNoise capped at <= 40%');
assert.ok(safeVoiceChain.effectiveSettings.dynamics.ratio <= SAFE_MODE_CAPS.voiceDynamicsRatioMax, 'Dynamics Ratio capped at <= 4.0:1');
assert.ok(safeVoiceChain.effectiveSettings.eq.mudGainDb >= SAFE_MODE_CAPS.voiceEqMudCutMaxDb, 'Voice EQ low-mid cut capped at >= -4.0 dB');
assert.ok(safeVoiceChain.effectiveSettings.eq.presGainDb <= SAFE_MODE_CAPS.voiceEqPresenceBoostMaxDb, 'Voice EQ presence boost capped at <= +3.0 dB');

const safeAirVoice = makeTestAnalysis({
  kwRms: -18,
  tpDb: -8,
  noiseFloor: -68,
  snr: 42,
  sfm8k: 0.02,
  pSib: -24,
  bands: { presence: 0.01, sibilance: 0.01, lowMid: 0.12, rumble: 0.02 }
});
const safeAirWav = buildVoiceChain(safeAirVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
const safeAirLossy = buildVoiceChain(safeAirVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'lossy' });
assert.ok(safeAirWav.effectiveSettings.eq.airGainDb <= SAFE_MODE_CAPS.voiceEqAirBoostMaxDb, 'Air Shelf capped at <= +1.2 dB');
assert.ok(safeAirLossy.effectiveSettings.eq.airGainDb <= SAFE_MODE_CAPS.voiceEqAirBoostLossyMaxDb, 'Lossy Air Shelf capped at <= +1.0 dB');

const safeDnFx = safeVoiceChain.effects.find(e => e.id === 'denoise');
assert.ok(
  safeDnFx.warning && safeDnFx.warning.includes('≤ 40%') && safeDnFx.warning.includes('不保證完全消除'),
  'severe noise (> -42 dBFS) emits conservative DeNoise warning banner'
);
const severeNoiseText = formatReportText(makeState({ voice: severeNoisyMuddyVoice }));
assert.ok(severeNoiseText.includes('不保證完全消除'), 'report text carries conservative DeNoise warning');
assert.ok(!/Enhance\s*Speech/i.test(severeNoiseText), 'must never recommend black-box Enhance Speech');
for (const tc of extremeCases) {
  const txt = formatReportText(makeState({ voice: tc.voice, settings: tc.settings }));
  assert.ok(!/Enhance\s*Speech/i.test(txt), `no Enhance Speech mention in ${tc.name}`);
}

// 13. Check 13: Step 3 Delivery QC Traffic-Light Verification & Before/After Reconciliation
const qcPassAudio = makeTestAnalysis({
  kwRms: -14.2,
  tpDb: -3.1,
  lra: 8.0,
  dur: 30,
  noiseFloor: -65,
  bands: { lowMid: 0.13, sibilance: 0.04 }
});
const qcWarnAudio = makeTestAnalysis({
  kwRms: -16.0,
  tpDb: -2.7,
  lra: 18.0,
  dur: 30
});
const qcSquashedAudio = makeTestAnalysis({
  kwRms: -14.0,
  tpDb: -3.2,
  lra: 2.0,
  dur: 30
});
const qcFailAudio = makeTestAnalysis({
  kwRms: -10.0,
  tpDb: -2.0,
  lra: 7.0,
  dur: 30
});

const qcPassMixRes = evaluateDeliveryQc(qcPassAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', qcMode: 'mix' }, noisySibilantVoice);
assert.equal(qcPassMixRes.overall.level, 'pass', 'compliant mix master scores green PASS');
assert.ok(qcPassMixRes.lights.every(l => l.level === 'pass'), 'all 3 lights PASS for compliant master');
assert.ok(qcPassMixRes.comparison && qcPassMixRes.comparison.rows.length === 3, 'mix mode comparison has 3 core rows and hides single-track noise row');
assert.ok(!qcPassMixRes.comparison.rows.some(r => r.id === 'noise'), 'mix mode hides single-track noise proxy');
assert.equal(qcPassMixRes.remediation.allPass, true);
assert.ok(qcPassMixRes.remediation.summary.includes('已達交片標準，無需額外補救'));

const qcPassRes = evaluateDeliveryQc(qcPassAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', qcMode: 'voice' }, noisySibilantVoice);
assert.ok(qcPassRes.comparison && qcPassRes.comparison.rows.length === 6, 'voice mode shows full 6 reconciliation rows when Step 1 Voice exists');

const qcSoloRes = evaluateDeliveryQc(qcPassAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' }, null);
assert.equal(qcSoloRes.comparison, null, 'comparison omitted safely when source missing');

const qcWarnRes = evaluateDeliveryQc(qcWarnAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.equal(qcWarnRes.overall.level, 'warn', 'warning thresholds yield amber WARN');
assert.equal(qcWarnRes.lights.find(l => l.id === 'peak').level, 'warn', '0.3 dB over targetTp triggers peak WARN');
assert.equal(qcWarnRes.lights.find(l => l.id === 'loudness').level, 'warn', '2.0 dB below targetLufs triggers loudness WARN');
assert.equal(qcWarnRes.lights.find(l => l.id === 'dynamics').level, 'warn', 'LRA > 15 LU triggers dynamics WARN');

const qcSquashedRes = evaluateDeliveryQc(qcSquashedAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.equal(qcSquashedRes.lights.find(l => l.id === 'dynamics').badge, '過度壓扁', 'LRA < 3 near ceiling triggers over-squashed WARN');

const qcFailRes = evaluateDeliveryQc(qcFailAudio, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.equal(qcFailRes.overall.level, 'fail', '> 0.5 dBTP and > 3 LU off yield red FAIL');
assert.equal(qcFailRes.lights.find(l => l.id === 'peak').level, 'fail');
assert.equal(qcFailRes.lights.find(l => l.id === 'loudness').level, 'fail');

const qcNaturalRes = evaluateDeliveryQc(qcWarnAudio, { platform: PLATFORM_PRESETS.company_natural, outFmt: 'wav' });
assert.equal(
  qcNaturalRes.lights.find(l => l.id === 'loudness').level,
  'pass',
  'switching target from -14 to -16 LUFS turns -16.0 LUFS master loudness green PASS in real time'
);

const qcReportText = formatReportText({
  ...makeState({ voice: noisySibilantVoice }),
  tracks: {
    voice: { filename: 'voice.wav', analysis: noisySibilantVoice },
    bgm: null,
    qc: { filename: 'final-export.wav', analysis: qcPassAudio }
  }
});
assert.ok(qcReportText.includes('[步驟 3 · 交片紅綠燈複檢] final-export.wav'), 'full report text exports Step 3 QC results');
assert.ok(qcReportText.includes('PR 即時補救建議'), 'full report text exports remediation guidance');

// 14. Check 14: Speech segment spread warning across diagVoice, buildTrackReport, and formatReportText
const spreadVoice = makeTestAnalysis({
  segmentSpreadLu: 10.2,
  speechSegmentWarning: true,
  speechSegments: {
    quietest: { startSec: 2.0, endSec: 5.0, peakSec: 3.5, lufs: -28.2 },
    loudest: { startSec: 12.0, endSec: 15.0, peakSec: 13.5, lufs: -18.0 }
  }
});
const spreadDiags = diagVoice(spreadVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.ok(
  spreadDiags.some(d => d.lvl === 'severe' && d.desc.includes('10.2 dB') && d.desc.includes('剪開單獨調 Clip Gain')),
  'diagVoice raises severe segment spread warning'
);
const spreadState = makeState({ voice: spreadVoice });
const spreadReport = buildTrackReport('voice', spreadState);
assert.ok(spreadReport.segmentSpreadWarning.includes('10.2 dB'), 'buildTrackReport exposes segmentSpreadWarning banner text');
assert.ok(formatReportText(spreadState).includes('剪開單獨調 Clip Gain'), 'formatReportText includes segment spread guidance');

// 15. Check 15: Step 3 3-Mode Target Logic (bgm duck bed -31 LUFS) & PR v26 Remediation Bounds
const qcBgmCompliant = makeTestAnalysis({ kwRms: -31.5, tpDb: -5.2, lra: 6.5, dur: 30, bands: { vocalOverlap: 0.14, lowMid: 0.22 } });
const qcBgmResOk = evaluateDeliveryQc(
  qcBgmCompliant,
  { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', duckType: 'vlog', qcMode: 'bgm' },
  { bgm: bgmClash }
);
assert.equal(qcBgmResOk.targetLufs, -31.0, 'bgm mode derives -31.0 LUFS (-14 - 17) dialogue bed target');
assert.equal(qcBgmResOk.overall.level, 'pass', 'ducked -31.5 LUFS BGM scores green PASS (no false quiet failure)');
assert.equal(qcBgmResOk.remediation.allPass, true);
assert.ok(qcBgmResOk.comparison && qcBgmResOk.comparison.rows.length === 5, 'bgm mode compares 5 BGM/masking rows');
assert.ok(qcBgmResOk.comparison.rows.some(r => r.id === 'vocalOverlap'), 'bgm comparison includes vocalOverlap band');

const qcBgmTooQuiet = makeTestAnalysis({ kwRms: -52.0, tpDb: -2.1, lra: 17.0, dur: 30 });
const qcBgmRemRes = evaluateDeliveryQc(
  qcBgmTooQuiet,
  { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', duckType: 'vlog', qcMode: 'bgm' },
  { bgm: bgmClash }
);
assert.equal(qcBgmRemRes.overall.level, 'fail');
const bgmPeakRem = qcBgmRemRes.remediation.items.find(i => i.id === 'remedy-peak');
const bgmLoudRem = qcBgmRemRes.remediation.items.find(i => i.id === 'remedy-loudness');
assert.ok(bgmPeakRem && bgmPeakRem.effectName.includes('Master 總軌 · Hard Limiter'));
assert.equal(bgmPeakRem.numericValues.ceilingDbtp, -3.3);
assert.ok(bgmLoudRem && bgmLoudRem.numericValues.trackFaderDeltaDb === 15.0, 'bgm remediation caps Track Fader delta at +15.0 dB');
assert.ok(bgmLoudRem.numericValues.audioGainOverflowDb > 0, 'bgm remediation splits excess > +15 dB into Audio Gain overflow');

const qcVoiceTooQuiet = evaluateDeliveryQc(
  makeTestAnalysis({ kwRms: -17.2, tpDb: -2.6, lra: 2.0, dur: 30 }),
  { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', qcMode: 'voice' },
  { voice: noisySibilantVoice }
);
const vLoudRem = qcVoiceTooQuiet.remediation.items.find(i => i.id === 'remedy-loudness');
const vDynRem = qcVoiceTooQuiet.remediation.items.find(i => i.id === 'remedy-dynamics');
assert.equal(vLoudRem.numericValues.audioGainDeltaDb, 3.2, 'voice remediation suggests exact +3.2 dB Audio Gain delta');
assert.equal(vDynRem.numericValues.thresholdRaiseDb, 3.0, 'over-squashed remediation advises raising Threshold by +3.0 dB');

// Verify every remediation numeric value obeys PR_V26_LIMITS
for (const remRes of [qcWarnRes, qcSquashedRes, qcFailRes, qcBgmRemRes, qcVoiceTooQuiet]) {
  for (const item of remRes.remediation.items) {
    const nv = item.numericValues || {};
    if (nv.ceilingDbtp !== undefined) {
      inRange(nv.ceilingDbtp, PR_V26_LIMITS.hardLimiter.maxAmpMinDb, PR_V26_LIMITS.hardLimiter.maxAmpMaxDb, `${item.id}.ceiling`);
      inRange(nv.lookAheadMs, PR_V26_LIMITS.hardLimiter.lookAheadMinMs, PR_V26_LIMITS.hardLimiter.lookAheadMaxMs, `${item.id}.lookAhead`);
      inRange(nv.releaseMs, PR_V26_LIMITS.hardLimiter.releaseMinMs, PR_V26_LIMITS.hardLimiter.releaseMaxMs, `${item.id}.release`);
    }
    if (nv.audioGainDeltaDb !== undefined) {
      inRange(nv.audioGainDeltaDb, PR_V26_LIMITS.audioGain.minDb, PR_V26_LIMITS.audioGain.maxDb, `${item.id}.audioGain`);
      inRange(nv.makeUpAltDb, PR_V26_LIMITS.dynamics.makeUpMinDb, PR_V26_LIMITS.dynamics.makeUpMaxDb, `${item.id}.makeUp`);
    }
    if (nv.trackFaderDeltaDb !== undefined) {
      assert.ok(nv.trackFaderDeltaDb <= PR_V26_LIMITS.trackFader.maxDb, `${item.id}.fader <= +15 dB`);
    }
    if (nv.ratio !== undefined) {
      inRange(nv.ratio, PR_V26_LIMITS.dynamics.ratioMin, PR_V26_LIMITS.dynamics.ratioMax, `${item.id}.ratio`);
    }
  }
}

// 16. Check 16: LocalStorage Calibration Log Build, Retention Cap (50), Stats & Strict Anonymization
const mockStoreData = new Map();
const mockStorage = {
  getItem: k => (mockStoreData.has(k) ? mockStoreData.get(k) : null),
  setItem: (k, v) => mockStoreData.set(k, String(v)),
  removeItem: k => mockStoreData.delete(k)
};

const confidentialState = {
  settings: { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav', duckType: 'vlog', qcMode: 'mix' },
  tracks: {
    voice: { filename: 'CONFIDENTIAL-Client_CEO_Speech_Take99.wav', audioBuffer: { fakeBuffer: true }, analysis: noisySibilantVoice },
    bgm: { filename: 'SECRET-Licensed_Track_Final.mp3', audioBuffer: { fakeBuffer: true }, analysis: bgmClash },
    qc: { filename: 'FINAL_EXPORT_DO_NOT_LEAK.wav', audioBuffer: { fakeBuffer: true }, analysis: qcFailAudio }
  }
};
const confidentialQcResult = evaluateDeliveryQc(
  confidentialState.tracks.qc.analysis,
  confidentialState.settings,
  { voice: noisySibilantVoice, bgm: bgmClash }
);
const calEntry = buildCalibrationEntry(confidentialState, confidentialQcResult, '已掛 Master Limiter', {
  id: 'cal-test-1',
  recordedAt: '2026-12-17T08:00:00.000Z'
});
assert.equal(calEntry.appVersion, '0.7.2');
assert.equal(calEntry.qcMode, 'mix');
assert.equal(calEntry.targetLufs, -14);
assert.equal(calEntry.targetTp, -3.0);
assert.ok(calEntry.sourceMetrics && calEntry.suggestedSummary && calEntry.qcMetrics && calEntry.deltas && calEntry.statuses);

appendCalibrationEntry(calEntry, mockStorage);
for (let i = 0; i < 54; i++) {
  const dummy = buildCalibrationEntry(confidentialState, confidentialQcResult, `note-${i}`, {
    id: `cal-cap-${i}`,
    recordedAt: `2026-12-17T08:${String(i).padStart(2, '0')}:00.000Z`
  });
  appendCalibrationEntry(dummy, mockStorage);
}
const loadedCapped = loadCalibrationLog(mockStorage);
assert.equal(loadedCapped.length, CALIBRATION_LOG_MAX, 'calibration log enforces 50-entry retention cap');
assert.equal(loadedCapped[0].id, 'cal-cap-53', 'newest calibration entry appears first');

const calStats = computeCalibrationStats(loadedCapped);
assert.equal(calStats.totalCount, 50);
assert.equal(calStats.readyForCalibration, true);
assert.equal(calStats.peakOverCount, 50);

const mdReport = formatCalibrationMarkdown([calEntry]);
const jsonExport = serializeCalibrationJson([calEntry]);
for (const payload of [JSON.stringify(calEntry), mdReport, jsonExport, mockStoreData.get(CALIBRATION_LOG_KEY)]) {
  for (const forbidden of ['CONFIDENTIAL', 'CEO_Speech', 'SECRET', 'FINAL_EXPORT', '.wav', '.mp3', 'fakeBuffer', 'issues/new']) {
    assert.ok(!payload.includes(forbidden), `anonymized calibration output must never contain "${forbidden}"`);
  }
}

const afterDel = deleteCalibrationEntry('cal-cap-53', mockStorage);
assert.equal(afterDel.length, 49);
clearCalibrationLog(mockStorage);
assert.equal(loadCalibrationLog(mockStorage).length, 0);

// 17. Acoustic formula calibration: 0.3 dB limiter margin, MakeUp/Fader loss compensation, and sourceLufs log
const calVoiceInput = makeTestAnalysis({
  kwRms: -22.0,
  tpDb: -6.0,
  lra: 12.0,
  bands: { rumble: 0.1, lowMid: 0.26, presence: 0.02, sibilance: 0.08 }
});
const calLoudChain = buildVoiceChain(calVoiceInput, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'pcm' });
const calYtChain = buildVoiceChain(calVoiceInput, { platform: PLATFORM_PRESETS.youtube, outFmt: 'pcm' });
const calLoudLimFx = calLoudChain.effects.find(e => e.id === 'limiter');
const calYtLimFx = calYtChain.effects.find(e => e.id === 'limiter');
assert.equal(calLoudChain.effectiveSettings.limiter.ceilingDbtp, -3.3, 'v0.7.2 company_loud Hard Limiter reserves 0.3 dB -> -3.3 dB');
assert.equal(calLoudLimFx.params.find(p => p.name === 'Maximum Amplitude')?.value, '-3.3 dB');
assert.ok(calLoudLimFx.params.find(p => p.name === 'Maximum Amplitude')?.note.includes('0.3 dB'));
assert.equal(calYtChain.effectiveSettings.limiter.ceilingDbtp, -1.3, 'v0.7.2 youtube Hard Limiter reserves 0.3 dB -> -1.3 dB');
assert.equal(calYtLimFx.params.find(p => p.name === 'Maximum Amplitude')?.value, '-1.3 dB');

const calLoudDynFx = calLoudChain.effects.find(e => e.id === 'dynamics');
assert.ok(calLoudChain.effectiveSettings.dynamics.effectCompDb > 0, 'computes positive Dynamics/EQ loss compensation');
assert.ok(
  calLoudChain.effectiveSettings.dynamics.makeUpDb > calLoudChain.effectiveSettings.dynamics.baseMakeUpDb,
  'calibrated MakeUp exceeds raw residual when Dynamics and EQ negative cuts are active'
);
assert.ok(
  calLoudChain.effectiveSettings.dynamics.makeUpDb >= 0 && calLoudChain.effectiveSettings.dynamics.makeUpDb <= PR_V26_LIMITS.dynamics.makeUpMaxDb,
  'calibrated MakeUp stays within PR_V26_LIMITS.dynamics (0-24 dB)'
);
assert.ok(calLoudDynFx.params.find(p => p.name === 'MakeUp')?.note.includes('壓縮與 EQ 損耗補償'));

const calBgmInput = makeTestAnalysis({
  kwRms: -12.0,
  tpDb: -4.0,
  lra: 11.5,
  bands: { rumble: 0.1, bass: 0.2, lowMid: 0.28, mid: 0.24, vocalOverlap: 0.36 }
});
const calBgmChain = buildBgmChain(calBgmInput, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' }, calVoiceInput);
const calBgmRawDialogue = calBgmChain.faderPlan.targetBedLufs - calBgmInput.kwRms;
assert.ok(calBgmChain.faderPlan.bgmEffectCompDb > 0, 'BGM EQ/Dynamics compensation is positive when EQ/Dynamics active');
assert.ok(
  calBgmChain.faderPlan.dialogueFaderDb > calBgmRawDialogue,
  'BGM Track Fader compensates for EQ and Dynamics loudness loss'
);
assert.ok(
  calBgmChain.effects[0]?.params.some(p => p.note.includes('EQ/動態補償')),
  'BGM Track Fader reason notes EQ/動態補償'
);

const calQuietBgmInput = makeTestAnalysis({
  kwRms: -52.0,
  tpDb: -18.0,
  lra: 11.5,
  bands: { rumble: 0.1, bass: 0.2, lowMid: 0.28, mid: 0.24, vocalOverlap: 0.36 }
});
const calQuietBgmChain = buildBgmChain(calQuietBgmInput, { platform: PLATFORM_PRESETS.company_loud, duckType: 'vlog' }, calVoiceInput);
assert.equal(calQuietBgmChain.faderPlan.dialogueFaderDb, PR_V26_LIMITS.trackFader.maxDb, 'compensated extreme quiet BGM still clamps Track Fader at +15.0 dB');
assert.ok(calQuietBgmChain.faderPlan.dialogueOverflowDb > 0, 'excess compensated BGM gain overflows to Clip Audio Gain');

const calQcVoiceAnalysis = makeTestAnalysis({ kwRms: -14.2, tpDb: -2.0 });
const calQcPeakCompany = evaluateDeliveryQc(
  calQcVoiceAnalysis,
  { qcMode: 'voice', platform: PLATFORM_PRESETS.company_loud, outFmt: 'pcm', duckType: 'vlog' },
  { voice: calVoiceInput, bgm: null }
);
const calQcPeakCompanyRem = calQcPeakCompany.remediation.items.find(i => i.id === 'remedy-peak');
assert.equal(calQcPeakCompanyRem?.numericValues.ceilingDbtp, -3.3);
assert.equal(calQcPeakCompanyRem?.params.find(p => p.name === 'Maximum Amplitude')?.value, '-3.3 dB');
assert.ok(calQcPeakCompanyRem?.params.find(p => p.name === 'Maximum Amplitude')?.note.includes('0.3 dB'));

const calQcMixAnalysis = makeTestAnalysis({ kwRms: -14.2, tpDb: -0.2 });
const calQcPeakYt = evaluateDeliveryQc(
  calQcMixAnalysis,
  { qcMode: 'mix', platform: PLATFORM_PRESETS.youtube, outFmt: 'pcm', duckType: 'vlog' },
  { voice: calVoiceInput, bgm: calBgmInput }
);
const calQcPeakYtRem = calQcPeakYt.remediation.items.find(i => i.id === 'remedy-peak');
assert.equal(calQcPeakYtRem?.numericValues.ceilingDbtp, -1.3);
assert.equal(calQcPeakYtRem?.params.find(p => p.name === 'Maximum Amplitude')?.value, '-1.3 dB');

const calQcBgmAnalysis = makeTestAnalysis({ kwRms: -31.0, tpDb: -6.0 });
const calQcBgmPass = evaluateDeliveryQc(
  calQcBgmAnalysis,
  { qcMode: 'bgm', platform: PLATFORM_PRESETS.company_loud, outFmt: 'pcm', duckType: 'vlog' },
  { voice: calVoiceInput, bgm: calBgmInput }
);
const fakeCalStateWithFiles = {
  settings: { platform: PLATFORM_PRESETS.company_loud, outFmt: 'pcm', duckType: 'vlog', qcMode: 'voice' },
  tracks: {
    voice: { filename: 'secret-take-01.wav', analysis: calVoiceInput },
    bgm: { filename: 'secret-bgm-track.wav', analysis: calBgmInput },
    qc: { filename: 'secret-qc-final.wav', analysis: calQcVoiceAnalysis }
  }
};
const entryVoiceSrc = buildCalibrationEntry(fakeCalStateWithFiles, calQcPeakCompany, '測試 voice sourceLufs', { id: 'cal-17-v', recordedAt: '2026-12-18T00:00:00.000Z' });
const entryBgmSrc = buildCalibrationEntry({
  ...fakeCalStateWithFiles,
  settings: { ...fakeCalStateWithFiles.settings, qcMode: 'bgm' },
  tracks: { ...fakeCalStateWithFiles.tracks, qc: { filename: 'secret-qc-final.wav', analysis: calQcBgmAnalysis } }
}, calQcBgmPass, '測試 bgm sourceLufs', { id: 'cal-17-b', recordedAt: '2026-12-18T00:01:00.000Z' });
const entryMixSrc = buildCalibrationEntry({
  ...fakeCalStateWithFiles,
  settings: { ...fakeCalStateWithFiles.settings, qcMode: 'mix' },
  tracks: { ...fakeCalStateWithFiles.tracks, qc: { filename: 'secret-qc-final.wav', analysis: calQcMixAnalysis } }
}, calQcPeakYt, '測試 mix sourceLufs', { id: 'cal-17-m', recordedAt: '2026-12-18T00:02:00.000Z' });
const entryNullSrc = buildCalibrationEntry({
  settings: { platform: PLATFORM_PRESETS.youtube, outFmt: 'pcm', duckType: 'vlog', qcMode: 'mix' },
  tracks: { qc: { filename: 'secret-qc-final.wav', analysis: calQcMixAnalysis } }
}, calQcPeakYt, '測試 null sourceLufs', { id: 'cal-17-n', recordedAt: '2026-12-18T00:03:00.000Z' });

assert.equal(entryVoiceSrc.sourceLufs, -22.0);
assert.equal(entryBgmSrc.sourceLufs, -12.0);
assert.equal(entryMixSrc.sourceLufs, -22.0);
assert.equal(entryNullSrc.sourceLufs, null);

const v072Md = formatCalibrationMarkdown([entryVoiceSrc, entryBgmSrc, entryMixSrc, entryNullSrc]);
const v072Json = serializeCalibrationJson([entryVoiceSrc, entryBgmSrc, entryMixSrc, entryNullSrc]);
assert.ok(v072Md.includes('原始輸入 LUFS'), 'Markdown calibration table includes 原始輸入 LUFS column');
assert.ok(v072Md.includes('-22.0 LUFS') && v072Md.includes('-12.0 LUFS') && v072Md.includes('| — |'), 'Markdown calibration rows render -22.0 LUFS, -12.0 LUFS, and — fallback');
for (const secretName of ['secret-take-01.wav', 'secret-bgm-track.wav', 'secret-qc-final.wav']) {
  assert.ok(!v072Md.includes(secretName), `Markdown excludes source filename ${secretName}`);
  assert.ok(!v072Json.includes(secretName), `JSON excludes source filename ${secretName}`);
}

// 18. v0.7.2: boosted-noise/SNR DeNoise trigger, Dynamics Threshold +1.0 dB / Input Boost overflow, 0.3 dB margin, relative QC remediation
const quietRealVoice = makeTestAnalysis({
  kwRms: -39.3,
  actRms: -39.0,
  tpDb: -21.0,
  smpPkDb: -21.5,
  noiseFloor: -64.0,
  noiseFloorReliable: true,
  snr: 25.0,
  peakToLoudness: 18.3,
  crest: 18.3,
  lra: 8.5,
  bands: { rumble: 0.04, lowMid: 0.22, presence: 0.03, sibilance: 0.02 }
});
const quietRealChain = buildVoiceChain(quietRealVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assertVoiceWithinPrV26Limits(quietRealChain, 'v072-quiet-real-voice');
const quietDnFx = quietRealChain.effects.find(e => e.id === 'denoise');
assert.equal(quietDnFx.enabled, true, 'v0.7.2 enables DeNoise for -39.3 LUFS / -64 dBFS boosted voice');
assert.ok(quietRealChain.effectiveSettings.denoise.amountPct <= SAFE_MODE_CAPS.denoiseMaxPct, 'boosted DeNoise capped at <= 40%');
assert.equal(quietRealChain.effectiveSettings.denoise.effectiveNoiseFloor, -38.7, 'projected noise floor = -64.0 + 25.3 = -38.7 dBFS');
assert.ok(
  quietDnFx.why.includes('-64.0') && quietDnFx.why.includes('+25.3') && quietDnFx.why.includes('-38.7'),
  'boosted DeNoise reason explains raw noise, applied gain, and projected noise floor'
);
assert.ok(quietDnFx.warning.includes('≤ 40%') && quietDnFx.warning.includes('不保證完全消除'), 'projected severe noise triggers conservative warning banner');
assert.ok(!/Enhance\s*Speech/i.test(formatReportText(makeState({ voice: quietRealVoice }))), 'must never recommend black-box Enhance Speech');
const quietDiags = diagVoice(quietRealVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assert.ok(quietDiags.some(d => d.title.includes('增益後底噪放大風險')), 'diagVoice warns about boosted noise floor');

// Verify Dynamics Threshold = clamp(postGainLufs + 1.0, -60, 0) & non-capped Input Boost stays 0.0 dB
const expectedQuietThr = Number((quietRealVoice.kwRms + quietRealChain.effectiveSettings.clipGainDb + 1.0).toFixed(1));
assert.equal(quietRealChain.effectiveSettings.dynamics.thresholdDb, expectedQuietThr, 'quiet real voice Dynamics Threshold tracks postGain + 1.0 dB');
assert.equal(quietRealChain.effectiveSettings.limiter.inputBoostDb, 0, 'non-overflow voice keeps Hard Limiter Input Boost at 0.0 dB');
const expectedLoudThr = Number((calVoiceInput.kwRms + calLoudChain.effectiveSettings.clipGainDb + 1.0).toFixed(1));
assert.equal(calLoudChain.effectiveSettings.dynamics.thresholdDb, expectedLoudThr, 'normal voice Dynamics Threshold tracks postGain + 1.0 dB');

// Verify MakeUp overflow (> 24.0 dB) shifts <= 4.0 dB conservatively into Slot 5 Hard Limiter Input Boost
const extremeOverflowVoice = makeTestAnalysis({
  kwRms: -135.0,
  tpDb: -100.0,
  smpPkDb: -101.0,
  noiseFloor: -140.0,
  noiseFloorReliable: true,
  lra: 12.0,
  peakToLoudness: 20.0,
  bands: { rumble: 0.1, lowMid: 0.25, presence: 0.03, sibilance: 0.02 }
});
const overflowChain = buildVoiceChain(extremeOverflowVoice, { platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' });
assertVoiceWithinPrV26Limits(overflowChain, 'v072-makeup-overflow');
assert.equal(overflowChain.effectiveSettings.dynamics.makeUpDb, 24.0, 'MakeUp capped at PR v26 24.0 dB max');
assert.ok(overflowChain.effectiveSettings.dynamics.makeUpOverflowDb > 0, 'extreme quiet voice reports MakeUp overflow');
assert.equal(overflowChain.effectiveSettings.limiter.inputBoostDb, 4.0, 'MakeUp overflow conservatively capped at <= 4.0 dB in Hard Limiter Input Boost');
assert.equal(overflowChain.effects.find(e => e.id === 'limiter').params.find(p => p.name === 'Input Boost')?.value, '+4.0 dB');

// Verify Step 3 relative remediation for over-squashed LRA and minor peak overshoot (+0.02 dB)
const qcMinorOver = evaluateDeliveryQc(
  makeTestAnalysis({ kwRms: -14.2, tpDb: -2.98, lra: 2.0, dur: 30 }),
  { qcMode: 'mix', platform: PLATFORM_PRESETS.company_loud, outFmt: 'wav' },
  { voice: quietRealVoice }
);
const minorPeakRem = qcMinorOver.remediation.items.find(i => i.id === 'remedy-peak');
assert.equal(minorPeakRem?.numericValues.ceilingDbtp, -3.3, 'minor overshoot still recommends -3.3 dB baseline');
assert.equal(minorPeakRem?.numericValues.extraStepDownDb, 0.3, 'minor +0.02 dB overshoot uses min 0.3 dB step-down');
assert.equal(minorPeakRem?.numericValues.steppedCeilingDbtp, -3.6, 'stepped ceiling moves from -3.3 dB to -3.6 dB');
assert.ok(
  minorPeakRem?.tip.includes('-3.3 dB') && minorPeakRem.tip.includes('-3.6 dB') && minorPeakRem.tip.includes('不要重複填入相同數值'),
  'minor peak remediation warns not to re-enter the same ceiling value'
);
const minorPeakLight = qcMinorOver.lights.find(l => l.id === 'peak');
assert.ok(minorPeakLight.detail.includes('不要重複填入相同數值') && minorPeakLight.detail.includes('-3.6 dB'));

const relDynRem = qcMinorOver.remediation.items.find(i => i.id === 'remedy-dynamics');
assert.ok(relDynRem && !relDynRem.params.some(p => p.value.includes('2.2:1')), 'over-squashed LRA remediation must not emit fixed 2.2:1 Ratio');
assert.ok(relDynRem.params.some(p => p.value.includes('-0.5:1') && p.value.includes('1.5:1')), 'LRA remediation specifies relative -0.5:1 (min 1.5:1) Ratio back-off');
assert.ok(relDynRem.params.some(p => p.value.includes('+3.0 dB')), 'LRA remediation specifies relative +3.0 dB Threshold raise');
assert.ok(
  relDynRem.tip.includes('聽感自然，黃燈可直接交片，不必反覆重調'),
  'LRA remediation includes practical listening stop condition'
);
const relReportTxt = formatReportText({
  ...makeState({ voice: quietRealVoice }),
  tracks: {
    voice: { filename: 'quiet-voice.wav', analysis: quietRealVoice },
    bgm: null,
    qc: { filename: 'qc-minor.wav', analysis: makeTestAnalysis({ kwRms: -14.2, tpDb: -2.98, lra: 2.0, dur: 30 }) }
  }
});
assert.ok(relReportTxt.includes('提醒：') && relReportTxt.includes('不要重複填入相同數值') && relReportTxt.includes('聽感自然，黃燈可直接交片'));

console.log('Report self-test passed');
console.log(JSON.stringify({ ok: true, failures: [], checks: 18 }));
