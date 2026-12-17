import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_UPDATED_AT,
  APP_VERSION,
  BGM_CHAIN_ORDER,
  DEFAULT_PLATFORM_KEY,
  PLATFORM_PRESETS,
  VOICE_CHAIN_ORDER
} from '../src/config.js';
import {
  bgmFlags,
  buildBgmChain,
  buildEssentialSoundDuckPlan,
  buildReportData,
  buildVoiceChain,
  diagCommon,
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
assert.equal(DEFAULT_PLATFORM_KEY, 'company_loud', 'default preset is company_loud');
assert.equal(PLATFORM_PRESETS.company_loud.targetLufs, -14);
assert.equal(PLATFORM_PRESETS.company_loud.targetTp, -3.0);
assert.equal(PLATFORM_PRESETS.company_natural.targetLufs, -16);
assert.equal(PLATFORM_PRESETS.company_natural.targetTp, -3.0);

// 2. Core subtraction verified in index.html & collapsed details defaults
const removedIds = [
  'export-voice', 'export-bgm', 'export-mix', 'bitDepthSel', 'bgmLevelModeSel',
  'verify-voice', 'verify-bgm', 'prog-export-voice', 'prog-export-bgm',
  'reset-voice', 'reset-bgm', 'reset-mix', 'ab-btn', 'fx-range', 'fx-enable-cb'
];
removedIds.forEach(token => {
  assert.ok(!indexHtml.includes(token), `removed tuning/export token "${token}" must not appear in index.html`);
});
[
  'company_loud', 'company_natural', 'customDetails', 'essentialSoundDetails',
  'bgmStepGuard', 'wf-markers-voice', 'wf-markers-bgm', 'play-voice', 'loop-voice'
].forEach(token => {
  assert.ok(indexHtml.includes(token), `v0.5.0 token "${token}" present in index.html`);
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

// 3. Canonical PR Audio Track Mixer order & 1:1 parameter mapping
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
assert.ok(dnFx.params.some(p => p.name === 'Processing Focus') && dnFx.params.some(p => p.name === 'Amount'));
assert.ok(['Mode', 'Threshold', 'Center Frequency', 'Bandwidth'].every(k => deFx.params.some(p => p.name === k)), 'DeEsser lists all PR fields');

// Dynamics parameter order must match PR Dynamics UI
const dynNames = dyFx.params.map(p => p.name);
const expectedDynPrefix = ['Compressor', 'Threshold', 'Ratio', 'Attack', 'Release', 'MakeUp'];
assert.deepEqual(dynNames.slice(0, expectedDynPrefix.length), expectedDynPrefix, 'Dynamics parameters follow exact PR UI order');
assert.ok(dyFx.params[0].value.includes('勾選'), 'Dynamics explicitly indicates Compressor checkbox');

assert.ok(eqFx.params.some(p => p.name.startsWith('HP')) && eqFx.params.some(p => p.name.startsWith('Band')), 'Parametric EQ lists HP and Bands');
assert.equal(limFx.params.find(p => p.name === 'Maximum Amplitude')?.value, '-3.0 dB', 'Hard Limiter Maximum Amplitude locks to -3.0 dB');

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
assert.equal(bgmPaired.faderPlan.dialogueFaderDb, -19, 'BGM Track Fader drops -12 LUFS track to -31 LUFS bed (-19 dB)');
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
assert.equal(loudRes.effectiveSettings.dynamics.makeUpDb, 4, 'company_loud moves +4.0 dB residual to Compressor MakeUp');
assert.equal(loudRes.effectiveSettings.limiter.ceilingDbtp, -3.0);

assert.equal(natRes.effectiveSettings.clipGainDb, 2);
assert.equal(natRes.effectiveSettings.dynamics.makeUpDb, 2, 'company_natural (-16 LUFS) lowers Compressor MakeUp to +2.0 dB');
assert.equal(ytRes.effectiveSettings.clipGainDb, 4, 'youtube (-1.0 dBTP) relaxes Audio Gain cap to +4.0 dB');
assert.equal(ytRes.effectiveSettings.limiter.ceilingDbtp, -1.0);
assert.equal(lossyCustomRes.effectiveSettings.limiter.ceilingDbtp, -1.0, 'lossy format caps custom 0 dBTP at -1.0 dBTP');

const bgmNat = buildBgmChain(bgmClash, { platform: PLATFORM_PRESETS.company_natural, duckType: 'vlog' }, voiceClash);
assert.equal(bgmNat.faderPlan.dialogueFaderDb, -21, 'switching to company_natural (-16 LUFS) recalculates BGM Track Fader (-19 -> -21 dB)');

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

console.log('Report self-test passed');
console.log(JSON.stringify({ ok: true, failures: [], checks: 10 }));
