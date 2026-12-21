export const APP_VERSION = '0.7.2';
export const APP_UPDATED_AT = '2026-12-21';

export const PR_V26_LIMITS = {
  audioGain: { minDb: -96, maxDb: 96 },
  trackFader: { minDb: -Infinity, maxDb: 15 },
  denoise: { amountMinPct: 0, amountMaxPct: 100, gainMinDb: 0, gainMaxDb: 20 },
  deesser: {
    thresholdMinDb: -80,
    thresholdMaxDb: 0,
    freqMinHz: 500,
    freqMaxHz: 12000,
    bandwidthMinHz: 100,
    bandwidthMaxHz: 7500
  },
  dynamics: {
    thresholdMinDb: -60,
    thresholdMaxDb: 0,
    ratioMin: 1,
    ratioMax: 8,
    attackMinMs: 0.1,
    attackMaxMs: 10,
    releaseMinMs: 10,
    releaseMaxMs: 500,
    makeUpMinDb: 0,
    makeUpMaxDb: 24
  },
  parametricEq: {
    freqMinHz: 20,
    freqMaxHz: 24000,
    gainMinDb: -48,
    gainMaxDb: 48,
    qMin: 0,
    qMax: 10000,
    hpSlopes: [6, 12, 18, 24, 30, 36, 48],
    masterGainMinDb: -96,
    masterGainMaxDb: 48
  },
  hardLimiter: {
    maxAmpMinDb: -100,
    maxAmpMaxDb: 0,
    inputBoostMinDb: -100,
    inputBoostMaxDb: 50,
    lookAheadMinMs: 5,
    lookAheadMaxMs: 20,
    releaseMinMs: 40,
    releaseMaxMs: 200
  }
};

export const DENOISE_FOCUS_BUTTONS = {
  all:    '第 1 顆（— 全頻段 / All Frequencies）',
  lower:  '第 2 顆（┐_ 低頻段 / Lower Frequencies）',
  mid:    '第 3 顆（∩ 中頻段 / Mid Frequencies）',
  both:   '第 4 顆（∪ 最高與最低頻 / Highest & Lowest）',
  higher: '第 5 顆（_┌ 高頻段 / Higher Frequencies）'
};

export const SAFE_MODE_CAPS = {
  denoiseMaxPct: 40,
  severeNoiseFloorDbfs: -42,
  voiceEqMudCutMaxDb: -4.0,
  voiceEqPresenceBoostMaxDb: 3.0,
  voiceEqAirBoostMaxDb: 1.2,
  voiceEqAirBoostLossyMaxDb: 1.0,
  voiceDynamicsRatioMax: 4.0
};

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
  projectedNoiseWarnDbfs: -50,
  voiceSnrWarnDb: 34,
  peakSafetyMarginDb: 1.0,
  limiterInterSampleMarginDb: 0.3,
  targetToleranceDb: 1.0,
  loudnessSevereDiffDb: 8.0,
  loudnessHighSevereDiffDb: 6.0,
  plrThresholdDb: 18,
  plrSevereDb: 26,
  lraVoiceThresholdDb: 22,
  lraBgmThresholdDb: 16,
  segmentSpreadWarnLu: 8.0,
  segmentSpeechMinLufs: -55,
  segmentMinValidBlocks: 20,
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

export const DEFAULT_PLATFORM_KEY = 'company_loud';

export const PLATFORM_PRESETS = {
  company_loud:    { key: 'company_loud',    label: '公司影片標準・響亮版', targetLufs: -14, targetTp: -3.0 },
  company_natural: { key: 'company_natural', label: '公司影片標準・自然版', targetLufs: -16, targetTp: -3.0 },
  youtube:         { key: 'youtube',         label: 'Online / Streaming',   targetLufs: -14, targetTp: -1.0 },
  podcast:         { key: 'podcast',         label: 'Spoken / Podcast',     targetLufs: -16, targetTp: -1.0 },
  custom:          { key: 'custom',          label: '進階自訂',              targetLufs: -16, targetTp: -3.0 }
};

export const DEFAULT_QC_MODE = 'mix';

export const QC_MODES = {
  mix: {
    key: 'mix',
    label: '人聲＋BGM 最終混音',
    shortLabel: '最終混音 (mix)',
    lufsPassTol: 1.5,
    lufsWarnTol: 3.0
  },
  voice: {
    key: 'voice',
    label: '單獨人聲成品',
    shortLabel: '單獨人聲 (voice)',
    lufsPassTol: 1.5,
    lufsWarnTol: 3.0
  },
  bgm: {
    key: 'bgm',
    label: '單獨 BGM 成品',
    shortLabel: '單獨 BGM (bgm)',
    lufsPassTol: 2.0,
    lufsWarnTol: 4.0
  }
};

export const CALIBRATION_LOG_KEY = 'audio_qc_calibration_log_v1';
export const CALIBRATION_LOG_MAX = 50;

export const DUCK_MATRIX = {
  vlog:    { key: 'vlog',    label: 'Vlog / 一般企業片',     attMin: -20, attMax: -15, atkMin: 10, atkMax: 30, relMin: 250, relMax: 400 },
  podcast: { key: 'podcast', label: '長片 / 訪談 / Podcast', attMin: -18, attMax: -14, atkMin: 20, atkMax: 50, relMin: 400, relMax: 600 }
};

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

// Canonical Premiere Pro Audio Track Mixer order — shared by chain flow, cards, and text checklist.
export const VOICE_CHAIN_ORDER = [
  { id: 'audiogain', slot: '前置',   label: 'Audio Gain' },
  { id: 'denoise',   slot: 'Slot 1', label: 'DeNoise' },
  { id: 'deesser',   slot: 'Slot 2', label: 'DeEsser' },
  { id: 'dynamics',  slot: 'Slot 3', label: 'Dynamics' },
  { id: 'eq',        slot: 'Slot 4', label: 'Parametric EQ' },
  { id: 'limiter',   slot: 'Slot 5', label: 'Hard Limiter' }
];

export const BGM_CHAIN_ORDER = [
  { id: 'fader',  slot: 'Track Fader', label: 'Track Fader' },
  { id: 'bgmeq',  slot: 'Slot 1',      label: 'Parametric EQ' },
  { id: 'bgmdyn', slot: 'Slot 2',      label: 'Dynamics' }
];

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const toDb = a => 20 * Math.log10(Math.max(a, 1e-12));
export const dbToGain = db => Math.pow(10, db / 20);
export const round1 = v => Math.round(v * 10) / 10;
