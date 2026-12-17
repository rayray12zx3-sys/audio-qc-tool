import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_UPDATED_AT,
  APP_VERSION,
  PLATFORM_PRESETS,
  VOICE_CHAIN_ORDER
} from '../src/config.js';
import {
  bgmFlags,
  buildBgmChain,
  buildMixPlan,
  buildReportData,
  buildVoiceChain,
  computeBgmLevelPlan,
  diagCommon,
  formatReportText,
  makeTestAnalysis,
  voiceFlags
} from '../src/rules/engine.js';
import { escapeHtml } from '../src/ui/renderers.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageData = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

// 1. Entry HTML references ES module entry and stylesheet cleanly
assert.ok(indexHtml.includes('href="styles.css"'), 'index.html references styles.css');
assert.ok(indexHtml.includes('type="module" src="./src/main.js"'), 'index.html loads ES module src/main.js');

// 2. Version metadata consistency
assert.equal(packageData.version, APP_VERSION, 'package.json version matches APP_VERSION');

function makeState({ voice = null, bgm = null, settings = {}, mixOverrides = {} } = {}) {
  return {
    settings: {
      platform: PLATFORM_PRESETS.youtube,
      outFmt: 'wav',
      duckType: 'vlog',
      mixAlignMode: 'target',
      exportBitDepth: 24,
      ...settings
    },
    tracks: {
      voice: voice ? { filename: 'voice.wav', analysis: voice, overrides: {}, lastExport: null } : null,
      bgm: bgm ? { filename: 'bgm.wav', analysis: bgm, overrides: {}, lastExport: null } : null
    },
    mixOverrides
  };
}

// 3. Canonical effect chain order matches VOICE_CHAIN_ORDER 1:1
const voiceChain = buildVoiceChain(makeTestAnalysis({ kwRms: -20, tpDb: -6 }), { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' });
assert.deepEqual(
  voiceChain.effects.map(e => e.id),
  VOICE_CHAIN_ORDER.map(n => n.id),
  'buildVoiceChain effect order matches VOICE_CHAIN_ORDER identically'
);

// 4. Zero redundant EQ placeholder rows ('依上方各 Band')
const eqFx = buildVoiceChain(
  makeTestAnalysis({ bands: { rumble: 0.14, lowMid: 0.25, presence: 0.01 } }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
).effects.find(e => e.id === 'eq');
assert.ok(eqFx.enabled, 'EQ triggers when spectral issues exist');
assert.ok(eqFx.params.every(p => !String(p.value).includes('依上方各 Band')), 'EQ params contain no redundant placeholder rows');

// 5. DeEsser threshold shifts with Clip Gain
const quietSibilant = makeTestAnalysis({ kwRms: -24, tpDb: -14, bands: { sibilance: 0.14 } });
const sibChain = buildVoiceChain(quietSibilant, { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' });
const deEss = sibChain.effects.find(e => e.id === 'deesser');
const thrParam = deEss.params.find(p => p.name === 'Threshold');
assert.equal(thrParam.value, '-20 dB', 'DeEsser threshold tracks post-Clip-Gain level (-14 - 6 = -20 dB)');

// 6. Pause-aware noise floor suppresses false-positive DeNoise when audio has no pauses
const noPauseAudio = makeTestAnalysis({ noiseFloor: -24, noiseFloorReliable: false, snr: 8 });
assert.equal(voiceFlags(noPauseAudio).denoise, false, 'continuous speech without pauses suppresses automatic DeNoise');
const noisyWithPauses = makeTestAnalysis({ noiseFloor: -38, noiseFloorReliable: true, snr: 18 });
assert.equal(voiceFlags(noisyWithPauses).denoise, true, 'noisy speech with clear pauses triggers DeNoise');

// 7. Anti-phase protection
const antiPhase = makeTestAnalysis({
  stereo: { corr: -0.8, width: 0.9 },
  bands: { vocalOverlap: 0.8, lowMid: 0.8, mid: 0.8, sibilance: 0.2 }
});
const antiVoiceFlags = voiceFlags(antiPhase);
assert.equal(antiVoiceFlags.denoise, false);
assert.equal(antiVoiceFlags.eq, false);
assert.equal(antiVoiceFlags.deesser, false);
const antiBgmFlags = bgmFlags(antiPhase);
assert.equal(antiBgmFlags.stereoexp, false);
assert.equal(antiBgmFlags.maskeq, false);
assert.equal(antiBgmFlags.hp, false);
assert.equal(antiBgmFlags.bgmdyn, false);

// 8. BGM mix baseline aligns to target LUFS by default, and raw voice when explicitly selected
const rawQuietVoice = makeTestAnalysis({ kwRms: -26 });
const normalBgm = makeTestAnalysis({ kwRms: -14 });
const mixTarget = buildMixPlan(rawQuietVoice, normalBgm, { platform: PLATFORM_PRESETS.youtube, duckType: 'vlog', mixAlignMode: 'target' });
assert.equal(mixTarget.voiceRefLufs, -14, 'default mix aligns BGM to Voice target LUFS (-14)');
assert.equal(mixTarget.bgmBaseGainDb, 0, 'BGM at -14 LUFS needs 0 dB base gain for -14 target');
assert.equal(mixTarget.duckedBgmLufs, -31, 'ducked BGM applies Duck Amount once (-14 + -17 = -31 LUFS)');

const mixRaw = buildMixPlan(rawQuietVoice, normalBgm, { platform: PLATFORM_PRESETS.youtube, duckType: 'vlog', mixAlignMode: 'raw' });
assert.equal(mixRaw.voiceRefLufs, -26, 'raw mix mode aligns BGM to raw Voice LUFS (-26)');
assert.equal(mixRaw.bgmBaseGainDb, -12, 'raw mix mode sets base gain -12 dB');

// 9. Cross-track spectral masking upgrades BGM Masking EQ confidence
const clashRatio = Array.from({ length: 30 }, (_, i) => (i >= 18 && i <= 22 ? 0.14 : 0.01));
const vClash = makeTestAnalysis({ specRatio: clashRatio });
const bClash = makeTestAnalysis({ specRatio: clashRatio, bands: { vocalOverlap: 0.45, mid: 0.35 } });
const bChainCross = buildBgmChain(bClash, { platform: PLATFORM_PRESETS.youtube }, {}, vClash);
const maskCross = bChainCross.effects.find(e => e.id === 'maskeq');
assert.equal(maskCross.confidence, '中高', 'cross-track spectral comparison upgrades Masking EQ confidence');
assert.ok(maskCross.name.includes('雙軌頻譜避讓'), 'cross-track Masking EQ labeled clearly');

// 10. Report generation & HTML escaping
const nearPeak = diagCommon(makeTestAnalysis({ smpPkDb: -0.2, tpDb: -0.1, nearPeakCount: 7 }));
assert.ok(nearPeak.some(d => d.title === '接近滿刻度（削波風險）'));

const fullState = makeState({ voice: makeTestAnalysis(), bgm: makeTestAnalysis() });
const reportData = buildReportData(fullState);
assert.equal(reportData.meta.appVersion, APP_VERSION);
assert.equal(reportData.meta.appUpdatedAt, APP_UPDATED_AT);
const reportText = formatReportText(fullState);
assert.ok(reportText.includes(`工具版本：v${APP_VERSION} · 更新 ${APP_UPDATED_AT}`));
assert.ok(reportText.includes('Clip Gain → DeNoise → DeEsser → Dynamics → EQ → Limiter'));

assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');

// 11. Continuous data-driven Voice EQ (Gain + Concentration Q) & Dynamics (Ratio / Attack / Release)
const flatLowMidRatio = Array.from({ length: 30 }, (_, i) => (i >= 10 && i <= 13 ? 0.08 : 0.02));
const spikyLowMidRatio = Array.from({ length: 30 }, (_, i) => (i === 12 ? 0.28 : i >= 10 && i <= 13 ? 0.01 : 0.02));

const mildMudChain = buildVoiceChain(
  makeTestAnalysis({ bands: { lowMid: 0.21, presence: 0.024, sibilance: 0.02 }, specRatio: flatLowMidRatio }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
);
const severeMudChain = buildVoiceChain(
  makeTestAnalysis({ bands: { lowMid: 0.36, presence: 0.008, sibilance: 0.02 }, specRatio: spikyLowMidRatio }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
);
const sibDullChain = buildVoiceChain(
  makeTestAnalysis({ bands: { presence: 0.005, sibilance: 0.055 } }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
);
assert.ok(
  severeMudChain.effectiveSettings.eq.mudGainDb < mildMudChain.effectiveSettings.eq.mudGainDb,
  'heavier muddiness produces deeper continuous EQ cut'
);
assert.ok(
  severeMudChain.effectiveSettings.eq.mudQ > mildMudChain.effectiveSettings.eq.mudQ,
  'concentrated single-band resonance produces narrower dynamic Q'
);
assert.ok(
  severeMudChain.effectiveSettings.eq.presGainDb > mildMudChain.effectiveSettings.eq.presGainDb,
  'deeper presence deficit produces stronger continuous boost'
);
assert.ok(
  sibDullChain.effectiveSettings.eq.presGainDb <= 2.5,
  'presence boost caps conservatively at +2.5 dB when sibilance is elevated'
);

const calmDyn = buildVoiceChain(
  makeTestAnalysis({ kwRms: -20, peakToLoudness: 15, crest: 15, lra: 9, silentRatio: 0.08 }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
).effectiveSettings.dynamics;
const wildDyn = buildVoiceChain(
  makeTestAnalysis({ kwRms: -20, peakToLoudness: 30, crest: 30, lra: 28, silentRatio: 0.35 }),
  { platform: PLATFORM_PRESETS.youtube, outFmt: 'wav' }
).effectiveSettings.dynamics;
assert.ok(wildDyn.ratio > calmDyn.ratio, 'higher PLR/LRA increases continuous compressor Ratio');
assert.ok(wildDyn.attackMs < calmDyn.attackMs, 'higher PLR shortens continuous compressor Attack');
assert.ok(wildDyn.releaseMs > calmDyn.releaseMs, 'higher LRA/pause ratio lengthens continuous compressor Release');

// 12. Continuous cross-track BGM Masking EQ scaling & dynamic Q
const mildClashRatio = Array.from({ length: 30 }, (_, i) => (i >= 16 && i <= 23 ? 0.045 : 0.01));
const strongNarrowClashRatio = Array.from({ length: 30 }, (_, i) => (i === 20 ? 0.32 : 0.01));
const mildMaskChain = buildBgmChain(
  makeTestAnalysis({ specRatio: mildClashRatio, bands: { vocalOverlap: 0.35, mid: 0.28 } }),
  { platform: PLATFORM_PRESETS.youtube },
  {},
  makeTestAnalysis({ specRatio: mildClashRatio })
);
const strongMaskChain = buildBgmChain(
  makeTestAnalysis({ specRatio: strongNarrowClashRatio, bands: { vocalOverlap: 0.45, mid: 0.35 } }),
  { platform: PLATFORM_PRESETS.youtube },
  {},
  makeTestAnalysis({ specRatio: strongNarrowClashRatio })
);
assert.ok(
  strongMaskChain.effectiveSettings.maskeq.vocalCutDb <= mildMaskChain.effectiveSettings.maskeq.vocalCutDb,
  'stronger cross-track clash produces deeper BGM masking cut'
);
assert.ok(
  strongMaskChain.effectiveSettings.maskeq.vocalQ > mildMaskChain.effectiveSettings.maskeq.vocalQ,
  'narrower cross-track overlap produces narrower BGM masking Q'
);

// 13. BGM independent export level modes ('keep' | 'reference' | 'bed') sync PR/AU Ducking without double attenuation
const loudBgm = makeTestAnalysis({ kwRms: -10 });
const refPlan = computeBgmLevelPlan(loudBgm, { platform: PLATFORM_PRESETS.youtube, duckType: 'vlog', bgmLevelMode: 'reference' });
assert.equal(refPlan.applyLoudnessTrim, true);
assert.equal(refPlan.targetLufs, -14);
const mixWithRefBgm = buildMixPlan(rawQuietVoice, loudBgm, {
  platform: PLATFORM_PRESETS.youtube,
  duckType: 'vlog',
  mixAlignMode: 'target',
  bgmLevelMode: 'reference'
});
assert.equal(mixWithRefBgm.bgmBaseGainDb, 0, 'reference-exported BGM needs 0 dB PR/AU base gain');
assert.equal(mixWithRefBgm.duckAmountDb, -17, 'reference-exported BGM applies single Duck Amount in PR/AU');
assert.equal(mixWithRefBgm.duckedBgmLufs, -31);

const bedPlan = computeBgmLevelPlan(loudBgm, { platform: PLATFORM_PRESETS.youtube, duckType: 'vlog', bgmLevelMode: 'bed' });
assert.equal(bedPlan.applyLoudnessTrim, true);
assert.equal(bedPlan.targetLufs, -31);
const mixWithBedBgm = buildMixPlan(rawQuietVoice, loudBgm, {
  platform: PLATFORM_PRESETS.youtube,
  duckType: 'vlog',
  mixAlignMode: 'target',
  bgmLevelMode: 'bed'
});
assert.equal(mixWithBedBgm.bgmBaseGainDb, 0, 'bed-exported BGM needs 0 dB PR/AU base gain');
assert.equal(mixWithBedBgm.duckAmountDb, 0, 'bed-exported BGM sets PR/AU Duck Amount to 0 dB to prevent double attenuation');
assert.equal(mixWithBedBgm.duckedBgmLufs, -31);

// Verify baked mix export UI is removed from index.html
assert.ok(!indexHtml.includes('id="export-mix"'), 'baked mix export button removed from index.html');
assert.ok(indexHtml.includes('id="bgmLevelModeSel"'), 'BGM export level mode selector present in index.html');

console.log('Report self-test passed');
console.log(JSON.stringify({ ok: true, failures: [], checks: 13 }));
