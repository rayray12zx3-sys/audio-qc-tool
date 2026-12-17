export const APP_VERSION = '0.4.0';
export const APP_UPDATED_AT = '2026-12-01';

export const ANALYSIS_LIMITS = {
  maxBytes: 128 * 1024 * 1024,
  maxDurationSec: 300,
  metadataTimeoutMs: 5000,
  waveformBins: 640
};

export const THRESHOLDS = {
  nearFullScaleDb: -0.3,
  nearFullScaleAmp: Math.pow(10, -0.3 / 20),
  noiseBaseDbfs: -60,
  pauseSeparationDb: 12,
  pauseContinuousFloorDbfs: -45,
  peakSafetyMarginDb: 1.0,
  targetToleranceDb: 1.0,
  loudnessSevereDiffDb: 8.0,
  loudnessHighSevereDiffDb: 6.0,
  plrThresholdDb: 18,
  plrSevereDb: 26,
  lraVoiceThresholdDb: 22,
  lraBgmThresholdDb: 16,
  snrLowDb: 20,
  snrAirMinDb: 12.0,
  rumbleVoiceRatio: 0.06,
  rumbleVoiceMidRatio: 0.12,
  rumbleBgmRatio: 0.08,
  rumbleBgmMidRatio: 0.15,
  lowMidVoiceRatio: 0.18,
  presenceVoiceMinRatio: 0.03,
  sibilanceRatio: 0.06,
  sibilanceMidRatio: 0.12,
  hissRatio: 0.05,
  hissMidRatio: 0.10,
  zcrHighPerSec: 12000,
  sfmAirMax: 0.35,
  pSibAirThresholdDbfs: -9.0,
  dcOffsetLight: 0.02,
  dcOffsetMid: 0.05,
  stereoNarrowWidth: 0.15,
  stereoNarrowCorr: 0.98,
  bgmMaskHeuristicRatio: 0.32,
  bgmLowMidMaskRatio: 0.35,
  bgmMidMaskRatio: 0.25,
  crossTrackOverlapRatio: 0.16,
  autoGateNoiseFloorDbfs: -40
};

export const PLATFORM_PRESETS = {
  youtube:   { key: 'youtube',   label: 'Online / Streaming',        targetLufs: -14, targetTp: -1.0 },
  podcast:   { key: 'podcast',   label: 'Spoken / Podcast',          targetLufs: -16, targetTp: -1.0 },
  social:    { key: 'social',    label: 'Short-form',                targetLufs: -11, targetTp: -1.0 },
  broadcast: { key: 'broadcast', label: 'Broadcast-style reference', targetLufs: -23, targetTp: -2.0 },
  custom:    { key: 'custom',    label: '自訂',                       targetLufs: -16, targetTp: -1.0 }
};

export const DUCK_MATRIX = {
  vlog:    { key: 'vlog',    label: 'Vlog / 輕鬆內容', attMin: -20, attMax: -15, atkMin: 10, atkMax: 30, relMin: 250, relMax: 400 },
  podcast: { key: 'podcast', label: 'Podcast / 訪談',  attMin: -18, attMax: -14, atkMin: 20, atkMax: 50, relMin: 400, relMax: 600 }
};

export const BGM_LEVEL_MODES = {
  keep:      { key: 'keep',      label: '保留原曲響度',         short: '保留原曲',   suffix: 'bgm_keep' },
  reference: { key: 'reference', label: '對齊無對白基準',       short: '無對白基準', suffix: 'bgm_ref' },
  bed:       { key: 'bed',       label: '直接輸出對白墊底電平', short: '對白墊底',   suffix: 'bgm_bed' }
};

export const EXPORT_BIT_DEPTHS = [24, 16];

// ISO 266 1/3 Octave center frequencies (30 bands)
export const T3 = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160,
  200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
  2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000
];

export const DISPLAY_BANDS = [
  { label: '極低頻 63Hz',  index: 5,  color: '#60a5fa' },
  { label: '低頻 125Hz',   index: 8,  color: '#34d399' },
  { label: '中低頻 315Hz', index: 12, color: '#f59e0b' },
  { label: '中頻 800Hz',   index: 16, color: '#cbd5e1' },
  { label: '臨場 2kHz',    index: 20, color: '#fb923c' },
  { label: '明亮 4kHz',    index: 23, color: '#facc15' },
  { label: '氣息 8kHz',    index: 26, color: '#f472b6' },
  { label: '嘶聲 12.5kHz', index: 28, color: '#ef4444' }
];

// Canonical effect chain order — shared by top chain flow, audio graph, cards, and text report.
export const VOICE_CHAIN_ORDER = [
  { id: 'clipgain', label: 'Clip Gain' },
  { id: 'denoise',  label: 'DeNoise' },
  { id: 'deesser',  label: 'DeEsser' },
  { id: 'dynamics', label: 'Dynamics' },
  { id: 'eq',       label: 'EQ' },
  { id: 'limiter',  label: 'Limiter' }
];

export const BGM_CHAIN_ORDER = [
  { id: 'hp',        label: 'HP Filter' },
  { id: 'maskeq',    label: 'Masking EQ' },
  { id: 'stereoexp', label: 'Stereo Exp' },
  { id: 'bgmdyn',    label: 'Dynamics' },
  { id: 'duck',      label: 'Ducking' }
];

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const toDb = a => 20 * Math.log10(Math.max(a, 1e-12));
export const dbToGain = db => Math.pow(10, db / 20);
export const round1 = v => Math.round(v * 10) / 10;
