import {
  APP_UPDATED_AT,
  APP_VERSION,
  BGM_CHAIN_ORDER,
  BGM_LEVEL_MODES,
  DUCK_MATRIX,
  PLATFORM_PRESETS,
  T3,
  THRESHOLDS,
  VOICE_CHAIN_ORDER,
  clamp,
  round1
} from '../config.js';

export const monoDerivedReliable = a => !a?.stereo || a.stereo.corr >= 0;
export const peakToLoudness = a => a?.peakToLoudness ?? a?.crest ?? 0;

export function getEffectiveTp(platform, outFmt = 'wav') {
  return outFmt === 'lossy' ? Math.min(platform.targetTp, -1.0) : platform.targetTp;
}

export function getAirGainMax(outFmt = 'wav') {
  return outFmt === 'lossy' ? 1.0 : 1.5;
}

export function dynamicsSliderFromThreshold(thrDb) {
  return clamp(round1((-10.0 - thrDb) / 2.0), 0, 10);
}

export function dynamicsRatioFromSlider(sliderS) {
  return (1.0 + 0.4 * sliderS).toFixed(1);
}

export function deEssSliderFromAttenuation(targetDb) {
  const pts = [[0, 0], [4, -6.5], [6, -11.0], [8, -16.0], [10, -20.5]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [d0, v0] = pts[i];
    const [d1, v1] = pts[i + 1];
    if (targetDb <= v0 && targetDb >= v1) {
      const ratio = (targetDb - v0) / (v1 - v0);
      return clamp(round1(d0 + ratio * (d1 - d0)), 0, 10);
    }
  }
  return targetDb < -20.5 ? 10 : 0;
}

export function stripHtml(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function param(name, value, note, kind = 'Suggested Setting') {
  return { name, value, note: note || '', kind };
}

/**
 * Measure how concentrated spectral energy is inside [lo, hi] Hz across 1/3-octave bands.
 * Returns 0.0 when energy is spread evenly across bands (needs wider Q) and 1.0 when concentrated
 * in a single resonant band (needs narrower surgical Q).
 */
export function bandConcentration(specRatio, lo, hi) {
  if (!Array.isArray(specRatio) || specRatio.length !== T3.length) return 0.5;
  let sum = 0;
  let peak = 0;
  let count = 0;
  for (let i = 0; i < T3.length; i++) {
    const fc = T3[i];
    if (fc >= lo && fc <= hi) {
      const v = Math.max(0, specRatio[i] || 0);
      sum += v;
      if (v > peak) peak = v;
      count++;
    }
  }
  if (sum <= 1e-12 || count <= 1) return 0.5;
  const minPossible = 1 / count;
  return clamp((peak / sum - minPossible) / Math.max(1 - minPossible, 1e-6), 0, 1);
}

/**
 * Compute BGM independent stem export level plan based on bgmLevelMode ('keep' | 'reference' | 'bed').
 */
export function computeBgmLevelPlan(bgmAnalysis, settings = {}, voiceAnalysis = null) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const dm = DUCK_MATRIX[settings.duckType] || DUCK_MATRIX.vlog;
  const mode = BGM_LEVEL_MODES[settings.bgmLevelMode] ? settings.bgmLevelMode : 'keep';
  const alignMode = settings.mixAlignMode === 'raw' ? 'raw' : 'target';
  const voiceRefLufs = (alignMode === 'raw' && voiceAnalysis) ? voiceAnalysis.kwRms : platform.targetLufs;
  const attMid = Math.round((dm.attMin + dm.attMax) / 2);

  if (mode === 'reference') {
    const targetLufs = round1(voiceRefLufs);
    const previewGainDb = bgmAnalysis ? round1(targetLufs - bgmAnalysis.kwRms) : 0;
    return {
      mode,
      modeMeta: BGM_LEVEL_MODES.reference,
      applyLoudnessTrim: true,
      targetLufs,
      previewGainDb,
      voiceRefLufs,
      attMid
    };
  }
  if (mode === 'bed') {
    const targetLufs = round1(voiceRefLufs + attMid);
    const previewGainDb = bgmAnalysis ? round1(targetLufs - bgmAnalysis.kwRms) : 0;
    return {
      mode,
      modeMeta: BGM_LEVEL_MODES.bed,
      applyLoudnessTrim: true,
      targetLufs,
      previewGainDb,
      voiceRefLufs,
      attMid
    };
  }
  return {
    mode: 'keep',
    modeMeta: BGM_LEVEL_MODES.keep,
    applyLoudnessTrim: false,
    targetLufs: null,
    previewGainDb: 0,
    voiceRefLufs,
    attMid
  };
}

/**
 * True cross-track spectral masking evaluation when both Voice and BGM analyses are available.
 */
export function evaluateCrossTrackMasking(voiceAnalysis, bgmAnalysis) {
  if (!voiceAnalysis || !bgmAnalysis) return null;
  if (!monoDerivedReliable(voiceAnalysis) || !monoDerivedReliable(bgmAnalysis)) return null;
  const vRatio = voiceAnalysis.specRatio;
  const bRatio = bgmAnalysis.specRatio;
  if (!vRatio || !bRatio || vRatio.length !== T3.length || bRatio.length !== T3.length) return null;

  const bandOverlap = (lo, hi) => {
    let score = 0;
    let peakFc = (lo + hi) / 2;
    let peakScore = -1;
    let count = 0;
    for (let i = 0; i < T3.length; i++) {
      const fc = T3[i];
      if (fc >= lo && fc <= hi) {
        const s = Math.sqrt(Math.max(0, vRatio[i]) * Math.max(0, bRatio[i]));
        score += s;
        count++;
        if (s > peakScore) {
          peakScore = s;
          peakFc = fc;
        }
      }
    }
    const minP = count > 0 ? 1 / count : 0.5;
    const concentration = score > 1e-12 && count > 1
      ? clamp((peakScore / score - minP) / Math.max(1 - minP, 1e-6), 0, 1)
      : 0.5;
    return { score, peakFc, concentration };
  };

  const lowMid = bandOverlap(200, 450);
  const vocalCore = bandOverlap(800, 4000);
  const totalOverlap = lowMid.score + vocalCore.score;

  return {
    crossTrack: true,
    lowMidScore: lowMid.score,
    lowMidPeakFc: lowMid.peakFc,
    lowMidConcentration: lowMid.concentration,
    vocalCoreScore: vocalCore.score,
    vocalCorePeakFc: vocalCore.peakFc,
    vocalCoreConcentration: vocalCore.concentration,
    totalOverlap,
    hasLowMidClash: lowMid.score > 0.11 && bgmAnalysis.bands.lowMid > 0.14,
    hasVocalCoreClash: vocalCore.score > THRESHOLDS.crossTrackOverlapRatio && bgmAnalysis.bands.vocalOverlap > 0.22
  };
}

// ===== Shared & Track Diagnoses =====
export function diagCommon(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const effTp = getEffectiveTp(platform, settings.outFmt || 'wav');
  const d = [];
  if (a.smpPkDb >= THRESHOLDS.nearFullScaleDb) {
    d.push({
      title: '接近滿刻度（削波風險）',
      lvl: 'mid',
      desc: `Sample Peak ${a.smpPkDb.toFixed(1)} dBFS / Estimated True Peak ${a.tpDb.toFixed(1)} dBTP，偵測到 ${a.nearPeakCount} 個接近滿刻度樣本。此為瀏覽器端近似指標，請以波形與耳聽複核。`
    });
  } else if (a.tpDb > effTp) {
    d.push({
      title: 'Estimated True Peak 過高（Inter-sample 爆音風險）',
      lvl: 'mid',
      desc: `Estimated True Peak ${a.tpDb.toFixed(1)} dBTP 超過 ${effTp} dBTP 目標上限，轉檔或播放可能有爆音風險，建議由 Look-Ahead Limiter 限幅。`
    });
  }
  if (Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetLight) {
    d.push({
      title: 'DC Offset 直流偏移',
      lvl: Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetMid ? 'mid' : 'light',
      desc: `DC Offset 值 ${a.dcOffset.toFixed(4)}，可能造成剪輯點爆音或動態損失；直接匯出時系統將自動校正，在 AU 則可執行 DC Offset Correction。`
    });
  }
  if (a.stereo) {
    if (a.stereo.corr < 0) {
      d.push({
        title: '立體聲相位反相',
        lvl: a.stereo.corr < -0.3 ? 'severe' : 'mid',
        desc: `相關係數 ${a.stereo.corr.toFixed(2)} 為負值，混為單聲道時可能出現能量抵消（Phase Cancellation），已停用依賴 mono downmix 的降噪、EQ 與齒音建議。`
      });
    } else if (a.stereo.corr > THRESHOLDS.stereoNarrowCorr && a.stereo.width < THRESHOLDS.stereoNarrowWidth) {
      d.push({
        title: '立體聲場極窄（近似單聲道）',
        lvl: 'light',
        desc: `相關係數 ${a.stereo.corr.toFixed(2)}，左右聲道幾乎重疊；若需要空間感可考慮 Stereo Expander。`
      });
    }
  }
  return d;
}

export function diagVoice(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const effTp = getEffectiveTp(platform, settings.outFmt || 'wav');
  const tgt = platform.targetLufs;
  const d = diagCommon(a, settings);

  if (a.kwRms < tgt - THRESHOLDS.targetToleranceDb) {
    const diff = tgt - a.kwRms;
    d.push({
      title: '人聲音量不足',
      lvl: diff > THRESHOLDS.loudnessSevereDiffDb ? 'severe' : 'mid',
      desc: `Integrated Loudness ${a.kwRms.toFixed(1)} LUFS，低於目標 ${tgt} LUFS，差距 ${diff.toFixed(1)} dB（${platform.label}）。`
    });
  } else if (a.kwRms > tgt + THRESHOLDS.targetToleranceDb) {
    d.push({
      title: '人聲音量過高',
      lvl: a.kwRms > tgt + THRESHOLDS.loudnessHighSevereDiffDb ? 'severe' : 'mid',
      desc: `Integrated Loudness ${a.kwRms.toFixed(1)} LUFS，高於目標 ${tgt} LUFS。`
    });
  }

  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false;

  if (monoSafe && !noiseReliable) {
    d.push({
      title: '缺少純靜音停頓（底噪估算低信心）',
      lvl: 'light',
      desc: a.noiseFloorCaveat || '素材幾乎沒有明顯停頓，第 10 百分位反映的是語音能量而非環境底噪；已抑制自動高強度 DeNoise，避免誤傷人聲。'
    });
  } else if (monoSafe && a.noiseFloor > THRESHOLDS.noiseBaseDbfs) {
    const ov = a.noiseFloor - THRESHOLDS.noiseBaseDbfs;
    d.push({
      title: '背景雜音顯著',
      lvl: ov > 20 ? 'severe' : ov > 10 ? 'mid' : 'light',
      desc: `Estimated noise-floor proxy ${a.noiseFloor.toFixed(1)} dBFS，高於基準 ${THRESHOLDS.noiseBaseDbfs} dBFS，SNR ≈ ${a.snr.toFixed(1)} dB。`
    });
  }

  if (peakToLoudness(a) > THRESHOLDS.plrThresholdDb) {
    d.push({
      title: 'Peak-to-Loudness difference 偏大（PLR-like）',
      lvl: peakToLoudness(a) > THRESHOLDS.plrSevereDb ? 'severe' : 'mid',
      desc: `Peak-to-Loudness difference（PLR-like）${peakToLoudness(a).toFixed(1)} dB，音量起伏明顯，建議壓縮穩定動態。`
    });
  }

  const rawGain = tgt - a.kwRms;
  const safeGain = round1(effTp - a.tpDb - THRESHOLDS.peakSafetyMarginDb);
  if (rawGain > safeGain + 0.1) {
    d.push({
      title: 'Clip Gain 削波風險',
      lvl: 'severe',
      desc: `欲達 ${platform.label} 目標需增益 +${rawGain.toFixed(1)} dB，但 Estimated True Peak 為 ${a.tpDb.toFixed(1)} dBTP。已依 ${THRESHOLDS.peakSafetyMarginDb} dB 安全餘裕限制 Clip Gain 於 ${safeGain >= 0 ? '+' : ''}${safeGain.toFixed(1)} dB，剩餘 +${(rawGain - safeGain).toFixed(1)} dB 改由 Compressor MakeUp 補足。`
    });
  }

  if (monoSafe && a.lra > THRESHOLDS.lraVoiceThresholdDb) {
    d.push({
      title: 'RMS Range 過大（LRA-like）',
      lvl: 'mid',
      desc: `各句電平落差約 ${a.lra.toFixed(1)} dB，句子間忽大忽小，建議加大壓縮比或啟用動態壓縮。`
    });
  }
  if (monoSafe && a.bands.rumble > THRESHOLDS.rumbleVoiceRatio) {
    d.push({
      title: '低頻隆隆聲（Rumble）',
      lvl: a.bands.rumble > THRESHOLDS.rumbleVoiceMidRatio ? 'mid' : 'light',
      desc: `20–80Hz 能量佔比 ${(a.bands.rumble * 100).toFixed(1)}%，STFT 峰值頻率 ${a.bands.pkRumble} Hz，多為風切、桌面震動或空調低頻。`
    });
  }
  if (monoSafe && a.bands.lowMid > THRESHOLDS.lowMidVoiceRatio) {
    d.push({
      title: '中低頻濁厚（Muddiness）',
      lvl: 'light',
      desc: `200–400Hz 能量佔比 ${(a.bands.lowMid * 100).toFixed(1)}%，STFT 峰值頻率 ${a.bands.pkMuddy} Hz，建議適度削減提升清晰度。`
    });
  }
  if (monoSafe && a.bands.presence < THRESHOLDS.presenceVoiceMinRatio) {
    d.push({
      title: '聲音悶、缺乏臨場感',
      lvl: 'light',
      desc: `2–5kHz 臨場頻段能量佔比僅 ${(a.bands.presence * 100).toFixed(1)}%，建議於 ${a.bands.pkPresence} Hz 附近適度提升。`
    });
  }
  if (monoSafe && a.bands.hiss > THRESHOLDS.hissRatio) {
    d.push({
      title: '高頻噪音／嘶聲',
      lvl: a.bands.hiss > THRESHOLDS.hissMidRatio ? 'mid' : 'light',
      desc: `8kHz 以上能量佔比 ${(a.bands.hiss * 100).toFixed(1)}%，可能來自麥克風底噪或壓縮雜訊。`
    });
  }
  if (monoSafe && a.bands.sibilance > THRESHOLDS.sibilanceRatio) {
    d.push({
      title: '齒音過重（Sibilance）',
      lvl: a.bands.sibilance > THRESHOLDS.sibilanceMidRatio ? 'mid' : 'light',
      desc: `5–8kHz 齒音頻段能量佔比 ${(a.bands.sibilance * 100).toFixed(1)}%，STFT 峰值頻率 ${a.bands.pkSibilance} Hz，建議啟用 DeEsser。`
    });
  }
  if (monoSafe && a.zcr > THRESHOLDS.zcrHighPerSec) {
    d.push({
      title: '零交叉率偏高',
      lvl: 'light',
      desc: `每秒零交叉次數 ${Math.round(a.zcr).toLocaleString()}，高於常見語音範圍（3000–8000/s），留意高頻雜訊或電磁干擾。`
    });
  }
  if (d.length === 0) {
    d.push({
      title: '目前未見明顯風險',
      lvl: 'light',
      desc: '這份瀏覽器端估算未見明顯異常，可直接 A/B 試聽或套用基礎限幅後輸出。'
    });
  }
  return d;
}

export function diagBgm(a, settings = {}, voiceAnalysis = null) {
  const d = diagCommon(a, settings);
  const monoSafe = monoDerivedReliable(a);
  const cross = evaluateCrossTrackMasking(voiceAnalysis, a);

  if (cross && (cross.hasLowMidClash || cross.hasVocalCoreClash)) {
    const clashBands = [];
    if (cross.hasLowMidClash) clashBands.push(`中低頻 ${cross.lowMidPeakFc}Hz`);
    if (cross.hasVocalCoreClash) clashBands.push(`人聲核心 ${cross.vocalCorePeakFc}Hz`);
    d.push({
      title: '雙軌頻譜重疊（人聲 × BGM 遮蔽風險）',
      lvl: cross.hasVocalCoreClash ? 'mid' : 'light',
      desc: `交叉比對人聲與 BGM 1/3 Octave 頻譜後，發現於 ${clashBands.join('、')} 能量重疊明顯，建議於該頻點對 BGM 進行頻段避讓 EQ。`
    });
  } else if (monoSafe && a.bands.vocalOverlap > THRESHOLDS.bgmMaskHeuristicRatio) {
    d.push({
      title: 'BGM 語音頻帶能量偏高（單軌推測）',
      lvl: 'light',
      desc: `BGM 的 250–4000Hz 能量佔比 ${(a.bands.vocalOverlap * 100).toFixed(1)}%；目前尚未比對人聲頻譜（單軌 heuristic，信心低），匯入人聲後將自動切換為雙軌比對。`
    });
  }

  if (monoSafe && a.bands.rumble > THRESHOLDS.rumbleBgmRatio) {
    d.push({
      title: 'BGM 低頻堆積',
      lvl: a.bands.rumble > THRESHOLDS.rumbleBgmMidRatio ? 'mid' : 'light',
      desc: `20–80Hz 能量佔比 ${(a.bands.rumble * 100).toFixed(1)}%，與人聲混音時容易混濁，建議 High-Pass 收斂。`
    });
  }
  if (monoSafe && a.lra > THRESHOLDS.lraBgmThresholdDb) {
    d.push({
      title: 'BGM 動態起伏過大',
      lvl: 'light',
      desc: `響度變化範圍約 ${a.lra.toFixed(1)} dB，段落間音量落差明顯，建議先溫和壓縮再設 Ducking。`
    });
  }
  if (a.stereo && a.stereo.corr >= 0 && a.stereo.width < THRESHOLDS.stereoNarrowWidth) {
    d.push({
      title: 'BGM 聲場偏窄',
      lvl: 'light',
      desc: `聲像寬度指標 ${a.stereo.width.toFixed(2)}（0=單聲道 1=極寬），可考慮 Stereo Expander 讓出中央聲像給人聲。`
    });
  }
  if (d.length === 0) {
    d.push({
      title: 'BGM 目前未見明顯風險',
      lvl: 'light',
      desc: '頻譜與動態未見明顯異常，可直接獨立輸出 BGM WAV，並依下方指引於時間軸設定 Ducking。'
    });
  }
  return d;
}

// ===== Flags =====
export function voiceFlags(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false;
  const delta = platform.targetLufs - a.kwRms;
  const rumble = monoSafe && a.bands.rumble > THRESHOLDS.rumbleVoiceRatio;
  const muddy = monoSafe && a.bands.lowMid > THRESHOLDS.lowMidVoiceRatio;
  const dull = monoSafe && a.bands.presence < THRESHOLDS.presenceVoiceMinRatio;
  const hiss = monoSafe && a.bands.hiss > THRESHOLDS.hissRatio;
  const sibilance = monoSafe && a.bands.sibilance > THRESHOLDS.sibilanceRatio;
  const denoiseAmt = (monoSafe && noiseReliable)
    ? clamp(Math.round(((a.noiseFloor - THRESHOLDS.noiseBaseDbfs) / 30) * 80), 0, 80)
    : 0;
  const needsComp = peakToLoudness(a) > THRESHOLDS.plrThresholdDb
    || (monoSafe && a.lra > THRESHOLDS.lraVoiceThresholdDb)
    || Math.abs(delta) >= 1.5
    || a.kwRms > platform.targetLufs;

  // Air-shelf three-stage safety gate
  const airC1 = monoSafe && (!noiseReliable ? true : (a.noiseFloor <= THRESHOLDS.noiseBaseDbfs && a.snr > THRESHOLDS.snrAirMinDb));
  const airC2 = monoSafe && (a.sfm8k ?? 1) <= THRESHOLDS.sfmAirMax;
  const airC3 = monoSafe && a.bands.sibilance <= THRESHOLDS.sibilanceRatio && (a.pSib ?? 0) <= THRESHOLDS.pSibAirThresholdDbfs;
  const airShelf = monoSafe && noiseReliable && airC1 && airC2 && airC3;

  let airBlock = '';
  if (!monoSafe) airBlock = '左右聲道負相關，mono downmix 指標信心低，已停用 Noise／EQ／齒音衍生建議';
  else if (!noiseReliable) airBlock = '素材缺少純靜音停頓，無法確認高頻底噪安全，已保守阻斷空氣感提升';
  else if (!airC1) airBlock = '檢測到高頻噪底過高，已阻斷空氣感提升以防底噪放大';
  else if (!airC2) airBlock = '8–16kHz 頻譜平坦度偏高（疑似雜訊而非諧波），已阻斷空氣感提升';
  else if (!airC3) airBlock = '高頻齒音過重，請先經 De-Esser 處理後再評估空氣感提升';

  return {
    clipgain: true,
    denoise: denoiseAmt > 5,
    deesser: sibilance,
    dynamics: needsComp,
    eq: rumble || muddy || dull || airShelf,
    limiter: true,
    rumble,
    muddy,
    dull,
    hiss,
    sibilance,
    denoiseAmt,
    needsComp,
    delta,
    airShelf,
    airBlock,
    noiseReliable
  };
}

export function bgmFlags(a, voiceAnalysis = null) {
  const monoSafe = monoDerivedReliable(a);
  const cross = evaluateCrossTrackMasking(voiceAnalysis, a);
  const mudSer = cross ? cross.hasLowMidClash : (monoSafe && a.bands.lowMid > THRESHOLDS.bgmLowMidMaskRatio);
  const midSer = cross ? cross.hasVocalCoreClash : (monoSafe && a.bands.mid > THRESHOLDS.bgmMidMaskRatio);
  const maskEq = cross
    ? (cross.hasLowMidClash || cross.hasVocalCoreClash)
    : (monoSafe && (mudSer || midSer || a.bands.vocalOverlap > THRESHOLDS.bgmMaskHeuristicRatio));
  return {
    hp: monoSafe && a.bands.rumble > THRESHOLDS.rumbleBgmRatio,
    maskLowMid: mudSer,
    maskMid: midSer,
    maskeq: maskEq,
    stereoexp: Boolean(a.stereo && a.stereo.corr >= 0 && a.stereo.width < THRESHOLDS.stereoNarrowWidth),
    bgmdyn: monoSafe && a.lra > THRESHOLDS.lraBgmThresholdDb,
    duck: true,
    crossTrack: cross
  };
}

function mergeOverride(overrides, fxId, defaults) {
  const ov = overrides?.[fxId] || {};
  return {
    enabled: ov.enabled !== undefined ? Boolean(ov.enabled) : defaults.enabled,
    values: { ...defaults.values, ...(ov.values || {}) }
  };
}

// ===== Structured Voice Chain Builder (Canonical Order) =====
export function buildVoiceChain(a, settings = {}, overrides = {}) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const outFmt = settings.outFmt || 'wav';
  const tgt = platform.targetLufs;
  const effTp = getEffectiveTp(platform, outFmt);
  const delta = tgt - a.kwRms;
  const inRange = Math.abs(delta) <= THRESHOLDS.targetToleranceDb;

  const maxSafeGain = round1(effTp - a.tpDb - THRESHOLDS.peakSafetyMarginDb);
  const cgValRaw = round1(delta);
  const cgDefault = cgValRaw > maxSafeGain ? maxSafeGain : cgValRaw;
  const gainCapped = cgValRaw > maxSafeGain + 0.05;
  const residual = round1(cgValRaw - cgDefault);

  const flags = voiceFlags(a, settings);
  if (Math.abs(residual) > 0.1) {
    flags.needsComp = true;
    flags.dynamics = true;
  }
  const phaseLimited = !monoDerivedReliable(a);

  // 1. Clip Gain
  const cgState = mergeOverride(overrides, 'clipgain', {
    enabled: true,
    values: { gainDb: cgDefault }
  });
  const clipGainDb = cgState.enabled ? cgState.values.gainDb : 0;

  const clipgainFx = {
    id: 'clipgain',
    stepLabel: `Step 0 · Gain Staging（${platform.label}）`,
    name: 'Clip Gain（建議增益前置）',
    recommended: true,
    enabled: cgState.enabled,
    status: cgState.enabled ? '建議' : '已略過',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: '中高',
    why: gainCapped
      ? `原始 Delta ${cgValRaw >= 0 ? '+' : ''}${cgValRaw} dB 超過 ${effTp} dBTP 保守上限，建議限於 ${cgDefault >= 0 ? '+' : ''}${cgDefault} dB，剩餘由壓縮器補足`
      : `Target(${tgt} LUFS) − Integrated(${a.kwRms.toFixed(1)} LUFS) = ${cgDefault >= 0 ? '+' : ''}${cgDefault} dB`,
    controls: [
      { key: 'gainDb', label: '前置增益', min: -18, max: 18, step: 0.5, unit: 'dB', value: cgState.values.gainDb }
    ],
    params: [
      param('Set Gain To', `${cgState.values.gainDb >= 0 ? '+' : ''}${cgState.values.gainDb.toFixed(1)} dB`, gainCapped ? '已套用保守峰值上限，剩餘增益由 Compressor 補足' : '拉至目標響度，避免後續效果器雙重疊加'),
      param('Normalize All Peaks To', '不使用', '以響度增益控制，保留動態比例'),
      param('Safety Cap', gainCapped ? `限制於 ${cgDefault >= 0 ? '+' : ''}${cgDefault} dB` : '未觸發', `依 ${effTp} dBTP 與 ${THRESHOLDS.peakSafetyMarginDb} dB 餘裕計算`),
      param('Residual Gain Handling', gainCapped ? `+${residual.toFixed(1)} dB 轉由 Compressor MakeUp` : 'N/A', 'Clip Gain 達峰值安全上限時才啟用')
    ],
    steps: [
      '選取人聲 Clip → Audio Gain（快捷鍵 G）',
      `Set Gain To 輸入 ${cgState.values.gainDb >= 0 ? '+' : ''}${cgState.values.gainDb.toFixed(1)} dB`,
      gainCapped
        ? `剩餘 +${residual.toFixed(1)} dB 由下方 Compressor MakeUp 補足`
        : '確認後勿再套用 Adobe Auto-Match，以免覆蓋目標響度'
    ],
    note: gainCapped
      ? `Clip Gain 上限 = (${effTp} dBTP − ${a.tpDb.toFixed(1)} dBTP − ${THRESHOLDS.peakSafetyMarginDb} dB) = ${cgDefault >= 0 ? '+' : ''}${cgDefault} dB。`
      : '使用直接輸出 WAV 時，系統會在匯出前再做一次響度微調與 True-Peak 限幅驗證。'
  };

  // 2. DeNoise (Step 1a · Repair)
  const dnFocus = flags.rumble && flags.hiss ? 'Highest and Lowest Frequencies'
    : flags.rumble ? 'Lower Frequencies'
    : flags.hiss ? 'Higher Frequencies'
    : 'All Frequencies';
  const dnState = mergeOverride(overrides, 'denoise', {
    enabled: flags.denoise,
    values: { amountPct: flags.denoise ? flags.denoiseAmt : 0 }
  });
  const dnCompGain = clamp(Math.round(dnState.values.amountPct * 0.04), 0, 3);
  const denoiseFx = {
    id: 'denoise',
    stepLabel: 'Step 1 · Repair（修復與還原）',
    name: 'DeNoise（降噪與底噪閘門）',
    recommended: flags.denoise,
    enabled: dnState.enabled,
    status: dnState.enabled ? (flags.denoise ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 溫和底噪閘門',
    confidence: flags.noiseReliable && !phaseLimited ? '中' : '低',
    why: phaseLimited
      ? '左右聲道負相關，mono 衍生底噪低信心，已停用'
      : !flags.noiseReliable
      ? '素材缺少純靜音段，底噪估算信心低，已避免自動高強度降噪'
      : flags.denoise
      ? `Estimated noise-floor proxy ${a.noiseFloor.toFixed(1)} dBFS → 建議降噪量 ${flags.denoiseAmt}%`
      : `底噪 ${a.noiseFloor.toFixed(1)} dBFS 未達降噪門檻（基準 ${THRESHOLDS.noiseBaseDbfs} dBFS）`,
    controls: [
      { key: 'amountPct', label: '降噪強度', min: 0, max: 80, step: 5, unit: '%', value: dnState.values.amountPct }
    ],
    params: dnState.enabled ? [
      param('Processing Focus', dnFocus, '依頻譜雜訊集中位置鎖定頻段'),
      param('Amount', `${dnState.values.amountPct}%`, '過高會產生金屬感，請以 A/B 試聽確認'),
      param('Output Noise Only', 'False', '僅供試聽被濾除的雜訊，正式輸出關閉'),
      param('Gain', `+${dnCompGain} dB`, '補償降噪造成的微小響度損失')
    ] : [
      param('Effect Enabled', 'Off', !flags.noiseReliable ? '缺少純靜音停頓，保持關閉避免誤切人聲' : '未達降噪門檻，保持關閉即可')
    ],
    steps: dnState.enabled ? [
      'PR / AU 效果面板搜尋 DeNoise 拖曳至音軌（Gain 之後）',
      `Processing Focus 選 ${dnFocus}，Amount 設 ${dnState.values.amountPct}%`,
      '可先以瀏覽器 A/B 試聽確認未傷及氣音與字尾'
    ] : ['目前不需要套用 DeNoise，保持預設即可。']
  };

  // 3. DeEsser (Step 1b · Repair) — Fixed: threshold tracks post-Clip-Gain level!
  const deThrDefault = Math.round((a.kwRms + clipGainDb) - 6);
  const deAttenDefault = flags.sibilance
    ? round1(clamp(-6 - (a.bands.sibilance - THRESHOLDS.sibilanceRatio) * 100, -16, -3))
    : -4;
  const deState = mergeOverride(overrides, 'deesser', {
    enabled: flags.deesser,
    values: {
      freqHz: a.bands.pkSibilance || 6300,
      attenuationDb: deAttenDefault,
      thresholdDb: deThrDefault
    }
  });
  const deSliderD = deEssSliderFromAttenuation(deState.values.attenuationDb);
  const deesserFx = {
    id: 'deesser',
    stepLabel: 'Step 1 · Repair（修復與還原）',
    name: 'DeEsser（齒音抑制）',
    recommended: flags.deesser,
    enabled: deState.enabled,
    status: deState.enabled ? (flags.deesser ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: phaseLimited ? '低' : '中',
    why: phaseLimited
      ? '左右聲道負相關，mono 衍生齒音指標低信心，已停用'
      : flags.deesser
      ? `5–8kHz 齒音能量 ${(a.bands.sibilance * 100).toFixed(1)}%，峰值 ${a.bands.pkSibilance} Hz，門檻已隨 Clip Gain 對齊至 ${deThrDefault} dB`
      : '5–8kHz 齒音能量未達處理門檻',
    controls: [
      { key: 'freqHz', label: '中心頻率', min: 4500, max: 9000, step: 100, unit: 'Hz', value: deState.values.freqHz },
      { key: 'attenuationDb', label: '齒音衰減', min: -16, max: 0, step: 0.5, unit: 'dB', value: deState.values.attenuationDb }
    ],
    params: deState.enabled ? [
      param('Mode', 'Broadband', '整體頻段偵測，適合一般人聲對白'),
      param('Threshold', `${deState.values.thresholdDb} dB`, `已依前置 Clip Gain（${clipGainDb >= 0 ? '+' : ''}${clipGainDb.toFixed(1)} dB）平移門檻`),
      param('Center Frequency', `${deState.values.freqHz} Hz`, 'STFT 偵測到的齒音峰值頻率'),
      param('Bandwidth', '2000 Hz', '涵蓋摩擦音主要頻寬'),
      param('Output Sibilance Only', 'False', '僅試聽齒音時開啟，正式輸出關閉'),
      param('Essential Sound DeEss Slider', `${deSliderD}`, `對映衰減約 ${deState.values.attenuationDb.toFixed(1)} dB`)
    ] : [
      param('Effect Enabled', 'Off', '齒音未達門檻，保持關閉即可')
    ],
    steps: deState.enabled ? [
      '效果面板搜尋 DeEsser 拖曳至音軌（DeNoise 之後）',
      `設定 Center Frequency ${deState.values.freqHz} Hz、Threshold ${deState.values.thresholdDb} dB（或 Essential Sound 滑桿 ${deSliderD}）`,
      '開啟 A/B 試聽確認 S / Sh 刺耳感收斂且聲音不悶'
    ] : ['目前不需要套用 DeEsser，保持預設即可。']
  };

  // 4. Dynamics (Step 2) — Continuous data-driven Ratio / Attack / Release
  const plrVal = peakToLoudness(a);
  const plrExcess = Math.max(0, plrVal - THRESHOLDS.plrThresholdDb);
  const lraExcess = phaseLimited ? 0 : Math.max(0, a.lra - THRESHOLDS.lraVoiceThresholdDb);
  const effLra = phaseLimited ? 12 : a.lra;
  const effSilent = phaseLimited ? 0.2 : clamp(a.silentRatio ?? 0.2, 0, 0.6);

  const thrDefault = Math.round((a.kwRms + clipGainDb) - 3);
  const ratioDefault = round1(clamp(1.8 + plrExcess * 0.16 + lraExcess * 0.08, 1.8, 5.0));
  const attackMsDefault = Math.round(clamp(18 - Math.max(0, plrVal - 12) * 0.6, 6, 18));
  const releaseMsDefault = Math.round(clamp(105 + effLra * 2.6 + effSilent * 90, 100, 220));
  const mkDefault = Math.abs(residual) > 0.1 ? residual : 0;
  const allowAutoGate = !phaseLimited && flags.noiseReliable && a.noiseFloor > THRESHOLDS.autoGateNoiseFloorDbfs;

  const dynState = mergeOverride(overrides, 'dynamics', {
    enabled: flags.dynamics,
    values: {
      thresholdDb: thrDefault,
      ratio: ratioDefault,
      attackMs: attackMsDefault,
      releaseMs: releaseMsDefault,
      makeUpDb: mkDefault
    }
  });
  const sliderS = dynamicsSliderFromThreshold(dynState.values.thresholdDb);
  const sliderRatio = dynamicsRatioFromSlider(sliderS);
  const mkPlan2 = clamp(Math.round(delta * 0.65), -24, 24);

  const dynamicsFx = {
    id: 'dynamics',
    stepLabel: 'Step 2 · Dynamics（動態壓縮）',
    name: 'Dynamics（壓縮與電平穩定）',
    recommended: flags.dynamics,
    enabled: dynState.enabled,
    status: dynState.enabled ? (flags.dynamics ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: '中',
    why: flags.dynamics
      ? `依實測 PLR ${plrVal.toFixed(1)} dB、LRA ${phaseLimited ? '停用' : `${a.lra.toFixed(1)} dB`} 與停頓密度連續推算：Ratio ${ratioDefault.toFixed(1)}:1 · Attack ${attackMsDefault} ms · Release ${releaseMsDefault} ms`
      : '動態起伏與目標差距均在舒適區間內',
    controls: [
      { key: 'thresholdDb', label: '壓縮門檻', min: -36, max: -6, step: 1, unit: 'dB', value: dynState.values.thresholdDb },
      { key: 'ratio', label: '壓縮比', min: 1.5, max: 6.0, step: 0.1, unit: ':1', value: dynState.values.ratio },
      { key: 'attackMs', label: '啟動 Attack', min: 5, max: 30, step: 1, unit: 'ms', value: dynState.values.attackMs },
      { key: 'releaseMs', label: '釋放 Release', min: 80, max: 300, step: 5, unit: 'ms', value: dynState.values.releaseMs },
      { key: 'makeUpDb', label: '補償增益', min: -6, max: 12, step: 0.5, unit: 'dB', value: dynState.values.makeUpDb }
    ],
    params: dynState.enabled ? [
      param('AutoGate Enabled', allowAutoGate ? 'On' : 'Off', '僅於可信底噪高於 -40 dBFS 時啟用'),
      ...(allowAutoGate ? [
        param('AutoGate Threshold', `${Math.round(a.noiseFloor + 6)} dB`, '低於此電平視為靜音段並衰減'),
        param('AutoGate Attack / Release / Hold', '5 ms / 100 ms / 50 ms', '保留起音與語句尾音自然度')
      ] : []),
      param('Compressor Enabled', 'On', '穩定句間音量落差'),
      param('Compressor Threshold', `${dynState.values.thresholdDb} dB`, `已依前置 Clip Gain（${clipGainDb >= 0 ? '+' : ''}${clipGainDb.toFixed(1)} dB）對齊`),
      param('Ratio', `${dynState.values.ratio.toFixed(1)}:1`, `依 PLR 超標 +${plrExcess.toFixed(1)} dB 與 LRA 超標 +${lraExcess.toFixed(1)} dB 連續計算`),
      param('Attack / Release', `${Math.round(dynState.values.attackMs)} ms / ${Math.round(dynState.values.releaseMs)} ms`, '瞬態越尖銳 Attack 越快；語句越緊湊 Release 越快以避免抽吸感'),
      param('MakeUp Gain', `${dynState.values.makeUpDb >= 0 ? '+' : ''}${dynState.values.makeUpDb.toFixed(1)} dB`, dynState.values.makeUpDb !== 0 ? '補足 Clip Gain 受限之殘餘增益' : `配合 Clip Gain 前置設 0 dB（若不前置則可補約 ${mkPlan2 >= 0 ? '+' : ''}${mkPlan2} dB）`),
      param('Essential Sound Dynamics Slider', `${sliderS}`, `對映 Threshold ${dynState.values.thresholdDb} dB、Ratio ${sliderRatio}:1`)
    ] : [
      param('Effect Enabled', 'Off', '動態起伏在正常範圍，保持關閉即可')
    ],
    steps: dynState.enabled ? [
      '效果面板搜尋 Dynamics 拖曳至音軌（Repair 之後）',
      `啟用 Compressor，設 Threshold ${dynState.values.thresholdDb} dB / Ratio ${dynState.values.ratio.toFixed(1)}:1 / Attack ${Math.round(dynState.values.attackMs)} ms / Release ${Math.round(dynState.values.releaseMs)} ms / MakeUp ${dynState.values.makeUpDb >= 0 ? '+' : ''}${dynState.values.makeUpDb.toFixed(1)} dB`,
      `或於 Essential Sound 面板將「動態」滑桿設為 ${sliderS}`
    ] : ['目前不需要套用 Dynamics，保持預設即可。']
  };

  // 5. Parametric EQ (Step 3) — Continuous measured-excess Gain & spectral-concentration Q
  const rumbleExcess = Math.max(0, a.bands.rumble - THRESHOLDS.rumbleVoiceRatio);
  const hpFreqDefault = flags.rumble
    ? Math.round(clamp((a.bands.pkRumble || 60) + 15 + rumbleExcess * 150, 60, 110) / 5) * 5
    : 0;

  const mudExcess = Math.max(0, a.bands.lowMid - THRESHOLDS.lowMidVoiceRatio);
  const mudConc = bandConcentration(a.specRatio, 200, 450);
  const mudGainDefault = flags.muddy ? round1(clamp(-(1.5 + mudExcess * 20), -5.5, -1.5)) : 0;
  const mudQDefault = round1(clamp(1.1 + mudConc * 0.9, 1.1, 2.0));

  const presDeficit = Math.max(0, THRESHOLDS.presenceVoiceMinRatio - a.bands.presence);
  const presConc = bandConcentration(a.specRatio, 2000, 5000);
  const presSibCap = a.bands.sibilance > 0.045 ? 2.5 : 4.5;
  const presGainDefault = flags.dull
    ? round1(clamp(1.5 + (presDeficit / THRESHOLDS.presenceVoiceMinRatio) * 3.0, 1.5, presSibCap))
    : 0;
  const presQDefault = round1(clamp(0.9 + presConc * 0.4, 0.9, 1.3));

  const airMax = getAirGainMax(outFmt);
  const airPurity = clamp((THRESHOLDS.sfmAirMax - (a.sfm8k ?? THRESHOLDS.sfmAirMax)) / THRESHOLDS.sfmAirMax, 0, 1);
  const airGainDefault = flags.airShelf
    ? round1(clamp(0.6 + airPurity * (airMax - 0.6), 0.6, airMax))
    : 0;

  const eqState = mergeOverride(overrides, 'eq', {
    enabled: flags.eq,
    values: {
      hpFreqHz: hpFreqDefault,
      mudFreqHz: a.bands.pkMuddy || 315,
      mudGainDb: mudGainDefault,
      mudQ: mudQDefault,
      presFreqHz: a.bands.pkPresence || 2500,
      presGainDb: presGainDefault,
      presQ: presQDefault,
      airGainDb: airGainDefault
    }
  });

  const activeBands = [];
  if (eqState.enabled) {
    if (eqState.values.hpFreqHz >= 30) {
      activeBands.push({
        type: 'High-Pass Filter',
        freq: eqState.values.hpFreqHz,
        gain: null,
        q: null,
        slope: '−24 dB/Octave',
        reason: `20–80Hz 佔 ${(a.bands.rumble * 100).toFixed(1)}%（峰值 ${a.bands.pkRumble} Hz），濾除低頻隆隆聲並保留人聲基頻`
      });
    }
    if (Math.abs(eqState.values.mudGainDb) >= 0.2) {
      activeBands.push({
        type: eqState.values.mudGainDb < 0 ? 'Bell（Cut）' : 'Bell（Boost）',
        freq: eqState.values.mudFreqHz,
        gain: eqState.values.mudGainDb,
        q: eqState.values.mudQ,
        slope: null,
        reason: `200–400Hz 佔 ${(a.bands.lowMid * 100).toFixed(1)}%（超出基準 ${(mudExcess * 100).toFixed(1)}%），依頻段集中度推算 Q ${eqState.values.mudQ.toFixed(1)}`
      });
    }
    if (Math.abs(eqState.values.presGainDb) >= 0.2) {
      activeBands.push({
        type: eqState.values.presGainDb > 0 ? 'Bell（Boost）' : 'Bell（Cut）',
        freq: eqState.values.presFreqHz,
        gain: eqState.values.presGainDb,
        q: eqState.values.presQ,
        slope: null,
        reason: `2–5kHz 佔 ${(a.bands.presence * 100).toFixed(1)}%（低於基準 ${(presDeficit * 100).toFixed(1)}%${a.bands.sibilance > 0.045 ? '，已依齒音保守收斂上限' : ''}），推算 Q ${eqState.values.presQ.toFixed(1)}`
      });
    }
    if (Math.abs(eqState.values.airGainDb) >= 0.2) {
      activeBands.push({
        type: 'High Shelf',
        freq: 12000,
        gain: eqState.values.airGainDb,
        q: null,
        slope: 'Shelf 預設斜率',
        reason: `通過三重閘門（SFM ${(a.sfm8k ?? 0).toFixed(2)}），依高頻諧波純度推算${outFmt === 'lossy' ? '（有損格式收斂上限 +1.0 dB）' : ''}`
      });
    }
  }

  const eqParams = eqState.enabled && activeBands.length > 0
    ? [
        param('Main Gain', '0 dB', '維持整體電平，由 Gain / Limiter 控制音量'),
        ...activeBands.map((b, idx) => param(
          `Band ${idx + 1} · ${b.type}`,
          `${b.freq} Hz` + (b.gain !== null ? ` / ${b.gain >= 0 ? '+' : ''}${b.gain.toFixed(1)} dB` : '') + (b.q ? ` / Q ${b.q.toFixed(1)}` : '') + (b.slope ? ` / ${b.slope}` : ''),
          b.reason
        )),
        ...(flags.airBlock && !flags.airShelf && eqState.values.airGainDb === 0
          ? [param('Air Shelf (12kHz)', '已阻斷', flags.airBlock)]
          : [])
      ]
    : [param('Effect Enabled', 'Off', phaseLimited ? '負相關已停用頻譜 EQ 建議' : '頻段分布平衡，無需額外 EQ 修飾')];

  const eqSummaryParts = [];
  if (eqState.values.hpFreqHz >= 30) eqSummaryParts.push(`HP ${eqState.values.hpFreqHz}Hz`);
  if (Math.abs(eqState.values.mudGainDb) >= 0.2) eqSummaryParts.push(`中低 ${eqState.values.mudFreqHz}Hz ${eqState.values.mudGainDb.toFixed(1)}dB (Q${eqState.values.mudQ.toFixed(1)})`);
  if (Math.abs(eqState.values.presGainDb) >= 0.2) eqSummaryParts.push(`臨場 ${eqState.values.presFreqHz}Hz ${eqState.values.presGainDb >= 0 ? '+' : ''}${eqState.values.presGainDb.toFixed(1)}dB (Q${eqState.values.presQ.toFixed(1)})`);
  if (Math.abs(eqState.values.airGainDb) >= 0.2) eqSummaryParts.push(`空氣 +${eqState.values.airGainDb.toFixed(1)}dB`);

  const eqFx = {
    id: 'eq',
    stepLabel: 'Step 3 · EQ（等化器與空氣感）',
    name: 'Parametric Equalizer（等化器）',
    recommended: flags.eq,
    enabled: eqState.enabled && activeBands.length > 0,
    status: (eqState.enabled && activeBands.length > 0) ? (flags.eq ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: phaseLimited ? '低' : '中',
    why: phaseLimited
      ? '左右聲道負相關，mono 衍生頻譜低信心，已停用'
      : activeBands.length > 0
      ? `依音檔實測超標幅度與頻譜集中度客製：${eqSummaryParts.join(' · ')}`
      : '各頻段能量比例均在標準區間內',
    bands: activeBands,
    controls: [
      { key: 'hpFreqHz', label: '低切 HP', min: 0, max: 140, step: 5, unit: 'Hz', value: eqState.values.hpFreqHz },
      { key: 'mudGainDb', label: `中低 ${eqState.values.mudFreqHz}Hz`, min: -8, max: 4, step: 0.1, unit: 'dB', value: eqState.values.mudGainDb },
      { key: 'mudQ', label: '中低 Q 值', min: 0.7, max: 3.0, step: 0.1, unit: 'Q', value: eqState.values.mudQ },
      { key: 'presGainDb', label: `臨場 ${eqState.values.presFreqHz}Hz`, min: -4, max: 6, step: 0.1, unit: 'dB', value: eqState.values.presGainDb },
      { key: 'presQ', label: '臨場 Q 值', min: 0.7, max: 2.5, step: 0.1, unit: 'Q', value: eqState.values.presQ },
      { key: 'airGainDb', label: '空氣感 12kHz', min: 0, max: 3, step: 0.1, unit: 'dB', value: eqState.values.airGainDb }
    ],
    params: eqParams,
    steps: activeBands.length > 0 ? [
      '效果面板搜尋 Parametric Equalizer 拖曳至音軌（Dynamics 之後）',
      `依序開啟 Band 1 ~ Band ${activeBands.length} 並輸入對應頻率、增益與 Q 值`,
      '切換 A/B 試聽確認音色更乾淨而不單薄'
    ] : ['目前不需要套用 Parametric Equalizer，保持預設即可。']
  };

  // 6. Hard Limiter (Step 4)
  const limState = mergeOverride(overrides, 'limiter', {
    enabled: true,
    values: { ceilingDbtp: effTp }
  });
  const lbPlan2 = clamp(Math.round(delta * 0.35), -30, 30);
  const limiterFx = {
    id: 'limiter',
    stepLabel: 'Step 4 · Hard Limiter（True-Peak 防線）',
    name: 'Hard Limiter（Look-Ahead 限幅器）',
    recommended: true,
    enabled: limState.enabled,
    status: limState.enabled ? '建議' : '已略過',
    mode: 'Premiere Pro / Audition / Worker Look-Ahead',
    confidence: '中高',
    why: `將輸出 Estimated True Peak 穩定限制於 ${limState.values.ceilingDbtp.toFixed(1)} dBTP 以內（${platform.label}${outFmt === 'lossy' ? ' + 有損壓縮餘裕' : ''}）`,
    controls: [
      { key: 'ceilingDbtp', label: '峰值上限', min: -3.0, max: -0.3, step: 0.1, unit: 'dBTP', value: limState.values.ceilingDbtp }
    ],
    params: [
      param('Peak Mode', 'True Peak', '4x 插值跨樣本峰值偵測'),
      param('Input Boost', '0 dB', `配合 Clip Gain 前置設 0 dB（若不前置則可補約 ${lbPlan2 >= 0 ? '+' : ''}${lbPlan2} dB）`),
      param('Maximum Amplitude', `${limState.values.ceilingDbtp.toFixed(1)} dBTP`, '直接輸出 WAV 時由 Worker Look-Ahead Limiter 精確執行'),
      param('Look-Ahead Time', '5 ms', '預讀瞬態，減少削波失真'),
      param('Release Time', '50 ms', '平滑恢復，避免明顯抽吸感'),
      param('Link Channels', a.ch > 1 ? 'True' : 'False', a.ch > 1 ? '左右聲道連動維持聲像平衡' : '單聲道無需連動')
    ],
    steps: [
      '效果面板搜尋 Hard Limiter 拖曳至效果鏈最末端',
      `Peak Mode 選 True Peak，Maximum Amplitude 設 ${limState.values.ceilingDbtp.toFixed(1)} dBTP`,
      `直接匯出 WAV 後可於頁面上核對實測 LUFS 與 dBTP 是否貼近目標 ${tgt} LUFS`
    ]
  };

  return {
    flags: {
      clipgain: clipgainFx.enabled,
      denoise: denoiseFx.enabled,
      deesser: deesserFx.enabled,
      dynamics: dynamicsFx.enabled,
      eq: eqFx.enabled,
      limiter: limiterFx.enabled
    },
    effects: [clipgainFx, denoiseFx, deesserFx, dynamicsFx, eqFx, limiterFx],
    effectiveSettings: {
      clipGainDb,
      denoise: { enabled: denoiseFx.enabled, amountPct: dnState.values.amountPct, thresholdDb: Math.round(a.noiseFloor + 5) },
      deesser: { enabled: deesserFx.enabled, freqHz: deState.values.freqHz, attenuationDb: deState.values.attenuationDb },
      dynamics: {
        enabled: dynamicsFx.enabled,
        thresholdDb: dynState.values.thresholdDb,
        ratio: dynState.values.ratio,
        attackMs: dynState.values.attackMs,
        releaseMs: dynState.values.releaseMs,
        makeUpDb: dynState.values.makeUpDb
      },
      eq: { enabled: eqFx.enabled, ...eqState.values },
      limiter: { enabled: limiterFx.enabled, ceilingDbtp: limState.values.ceilingDbtp },
      targetLufs: tgt
    }
  };
}

// ===== Structured BGM Chain Builder =====
export function buildBgmChain(a, settings = {}, overrides = {}, voiceAnalysis = null) {
  const fl = bgmFlags(a, voiceAnalysis);
  const phaseLimited = !monoDerivedReliable(a);
  const cross = fl.crossTrack;
  const levelPlan = computeBgmLevelPlan(a, settings, voiceAnalysis);

  // 1. HP Filter (continuous excess scaling)
  const bgmRumbleExcess = Math.max(0, a.bands.rumble - THRESHOLDS.rumbleBgmRatio);
  const hpDefaultFreq = fl.hp
    ? Math.round(clamp((a.bands.pkRumble || 50) + bgmRumbleExcess * 140, 40, 100) / 5) * 5
    : 60;
  const hpState = mergeOverride(overrides, 'hp', {
    enabled: fl.hp,
    values: { hpFreqHz: hpDefaultFreq }
  });
  const hpFx = {
    id: 'hp',
    stepLabel: 'Step 1 · 低頻收斂',
    name: 'Parametric Equalizer（HP 低頻收斂）',
    recommended: fl.hp,
    enabled: hpState.enabled,
    status: hpState.enabled ? (fl.hp ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: phaseLimited ? '低' : '中',
    why: phaseLimited
      ? '左右聲道負相關，已停用 mono 衍生低頻建議'
      : fl.hp
      ? `20–80Hz 能量佔比 ${(a.bands.rumble * 100).toFixed(1)}%（峰值 ${a.bands.pkRumble} Hz），連續推算低切 ${hpDefaultFreq} Hz 避免與人聲基頻打架`
      : 'BGM 次低頻能量未達堆積門檻',
    controls: [
      { key: 'hpFreqHz', label: 'HP 截止頻率', min: 30, max: 120, step: 5, unit: 'Hz', value: hpState.values.hpFreqHz }
    ],
    params: hpState.enabled ? [
      param('HP Frequency', `${hpState.values.hpFreqHz} Hz`, '保留低音樂器基音，收斂次低頻隆隆聲'),
      param('HP Slope', '−12 dB/Octave', '平緩斜率保留鼓組與貝斯力度')
    ] : [param('Effect Enabled', 'Off', '低頻未達收斂門檻')],
    steps: hpState.enabled ? [
      '效果面板搜尋 Parametric Equalizer 拖曳至 BGM 軌',
      `啟用 HP Band，設 ${hpState.values.hpFreqHz} Hz / −12 dB/Oct`
    ] : ['無需額外低切，保持預設即可。']
  };

  // 2. Masking EQ — Continuous cross-track overlap / BGM-only excess & concentration Q
  const lowMidFreq = cross?.lowMidPeakFc || 350;
  const vocalFreq = cross?.vocalCorePeakFc || 1600;
  const lowMidQDefault = cross
    ? round1(clamp(1.0 + cross.lowMidConcentration * 0.8, 1.0, 1.8))
    : round1(clamp(1.0 + bandConcentration(a.specRatio, 200, 450) * 0.6, 1.0, 1.6));
  const vocalQDefault = cross
    ? round1(clamp(1.0 + cross.vocalCoreConcentration * 0.8, 1.0, 1.8))
    : round1(clamp(1.0 + bandConcentration(a.specRatio, 800, 4000) * 0.6, 1.0, 1.6));

  const lowMidCutDefault = fl.maskLowMid
    ? (cross
        ? round1(clamp(-(1.5 + Math.max(0, cross.lowMidScore - 0.11) * 18), -5.5, -1.5))
        : round1(clamp(-(1.5 + Math.max(0, a.bands.lowMid - THRESHOLDS.bgmLowMidMaskRatio) * 15), -4.5, -1.5)))
    : 0;
  const vocalCutDefault = fl.maskMid
    ? (cross
        ? round1(clamp(-(1.5 + Math.max(0, cross.vocalCoreScore - THRESHOLDS.crossTrackOverlapRatio) * 16), -6.0, -1.5))
        : round1(clamp(-(1.5 + Math.max(0, a.bands.mid - THRESHOLDS.bgmMidMaskRatio) * 14), -4.5, -1.5)))
    : (fl.maskeq && !fl.maskLowMid
        ? round1(clamp(-(1.5 + Math.max(0, a.bands.vocalOverlap - THRESHOLDS.bgmMaskHeuristicRatio) * 12), -4.5, -1.5))
        : 0);

  const maskState = mergeOverride(overrides, 'maskeq', {
    enabled: fl.maskeq,
    values: {
      lowMidFreqHz: lowMidFreq,
      lowMidCutDb: lowMidCutDefault,
      lowMidQ: lowMidQDefault,
      vocalFreqHz: vocalFreq,
      vocalCutDb: vocalCutDefault,
      vocalQ: vocalQDefault
    }
  });

  const maskBands = [];
  if (maskState.enabled) {
    if (Math.abs(maskState.values.lowMidCutDb) >= 0.2) {
      maskBands.push({
        type: 'Bell（Cut）',
        freq: maskState.values.lowMidFreqHz,
        gain: maskState.values.lowMidCutDb,
        q: maskState.values.lowMidQ,
        reason: cross
          ? `雙軌 200–450Hz 重疊指數 ${(cross.lowMidScore * 100).toFixed(1)}%，依重疊集中度推算 Q ${maskState.values.lowMidQ.toFixed(1)}`
          : `單軌推測：200–400Hz 佔 ${(a.bands.lowMid * 100).toFixed(1)}%（保守限幅 −4.5 dB 內）`
      });
    }
    if (Math.abs(maskState.values.vocalCutDb) >= 0.2) {
      maskBands.push({
        type: 'Bell（Cut）',
        freq: maskState.values.vocalFreqHz,
        gain: maskState.values.vocalCutDb,
        q: maskState.values.vocalQ,
        reason: cross
          ? `雙軌 800–4kHz 重疊指數 ${(cross.vocalCoreScore * 100).toFixed(1)}%，依重疊集中度推算 Q ${maskState.values.vocalQ.toFixed(1)}`
          : `單軌推測：語音頻帶佔 ${(a.bands.vocalOverlap * 100).toFixed(1)}%（保守限幅 −4.5 dB 內）`
      });
    }
  }

  const maskFx = {
    id: 'maskeq',
    stepLabel: 'Step 2 · 頻段避讓',
    name: cross ? 'Parametric Equalizer（雙軌頻譜避讓 EQ）' : 'Parametric Equalizer（BGM 語音頻帶避讓 · 單軌推測）',
    recommended: fl.maskeq,
    enabled: maskState.enabled && maskBands.length > 0,
    status: (maskState.enabled && maskBands.length > 0) ? (fl.maskeq ? '建議' : '手動啟用') : '不需要',
    mode: cross ? '雙軌頻譜交叉比對' : '單軌 Heuristic（匯入人聲可升級）',
    confidence: phaseLimited ? '低' : (cross ? '中高' : '低'),
    why: phaseLimited
      ? '左右聲道負相關，已停用 mono 衍生頻譜建議'
      : cross
      ? (maskBands.length ? `已與人聲頻譜交叉比對，依重疊強度連續推算：${maskBands.map(b => `${b.freq}Hz ${b.gain.toFixed(1)}dB (Q${b.q.toFixed(1)})`).join(' · ')}` : '雙軌頻譜交叉比對未見明顯遮蔽衝突')
      : (maskBands.length ? `僅分析 BGM：250–4000Hz 佔 ${(a.bands.vocalOverlap * 100).toFixed(1)}%（未比對人聲，已保守限幅）` : 'BGM 語音頻帶未達避讓門檻'),
    controls: [
      { key: 'lowMidCutDb', label: `中低 ${maskState.values.lowMidFreqHz}Hz`, min: -9, max: 0, step: 0.1, unit: 'dB', value: maskState.values.lowMidCutDb },
      { key: 'lowMidQ', label: '中低 Q 值', min: 0.7, max: 2.5, step: 0.1, unit: 'Q', value: maskState.values.lowMidQ },
      { key: 'vocalCutDb', label: `語音帶 ${maskState.values.vocalFreqHz}Hz`, min: -9, max: 0, step: 0.1, unit: 'dB', value: maskState.values.vocalCutDb },
      { key: 'vocalQ', label: '語音帶 Q 值', min: 0.7, max: 2.5, step: 0.1, unit: 'Q', value: maskState.values.vocalQ }
    ],
    params: maskBands.length > 0 ? [
      param('Main Gain', '0 dB', '維持整體電平，由 BGM 輸出電平模式或時間軸統一調整'),
      ...maskBands.map((b, idx) => param(`Band ${idx + 1} · ${b.type}`, `${b.freq} Hz / ${b.gain.toFixed(1)} dB / Q ${b.q.toFixed(1)}`, b.reason))
    ] : [param('Effect Enabled', 'Off', '目前無需對 BGM 挖空頻段')],
    steps: maskBands.length > 0 ? [
      '於 BGM 軌掛載 Parametric Equalizer',
      ...maskBands.map((b, idx) => `Band ${idx + 1}：${b.freq} Hz，Gain ${b.gain.toFixed(1)} dB，Q ${b.q.toFixed(1)}`),
      '直接獨立輸出 BGM WAV 後，可直接拖入 PR / AU 時間軸任意位置並搭配 Ducking'
    ] : ['目前無需額外避讓 EQ。']
  };

  // 3. Stereo Expander
  const stereoState = mergeOverride(overrides, 'stereoexp', {
    enabled: fl.stereoexp,
    values: { widthPct: fl.stereoexp ? 130 : 100 }
  });
  const stereoFx = {
    id: 'stereoexp',
    stepLabel: 'Step 3 · 聲場整理',
    name: 'Stereo Expander（立體聲展寬）',
    recommended: fl.stereoexp,
    enabled: stereoState.enabled,
    status: stereoState.enabled ? (fl.stereoexp ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / Mid-Side 直接輸出',
    confidence: phaseLimited ? '低' : '中',
    why: phaseLimited
      ? '左右聲道負相關（反相風險），禁止加寬立體聲'
      : fl.stereoexp
      ? `聲像寬度指標 ${a.stereo.width.toFixed(2)} 偏窄，適度展寬可讓出中央聲像給人聲`
      : (a.stereo ? `立體聲寬度 ${a.stereo.width.toFixed(2)} 已足夠` : '單聲道素材不適用立體聲展寬'),
    controls: a.ch >= 2 && !phaseLimited ? [
      { key: 'widthPct', label: '立體聲寬度', min: 100, max: 160, step: 5, unit: '%', value: stereoState.values.widthPct }
    ] : [],
    params: stereoState.enabled ? [
      param('Width', `${stereoState.values.widthPct}%`, '適度加寬讓出中央人聲位置'),
      param('Bass Mono Below', '150 Hz', '低頻維持單聲道避免相位抵消')
    ] : [param('Effect Enabled', 'Off', phaseLimited ? '反相風險下停用加寬' : '維持原本立體聲像即可')],
    steps: stereoState.enabled ? [
      '於 BGM 軌掛載 Stereo Expander',
      `Width 設為 ${stereoState.values.widthPct}%，並確保 150Hz 以下低頻保持居中`
    ] : ['無需調整立體聲寬度。']
  };

  // 4. BGM Dynamics — Continuous LRA scaling
  const bgmLraExcess = phaseLimited ? 0 : Math.max(0, a.lra - THRESHOLDS.lraBgmThresholdDb);
  const bgmThrDefault = Math.round(a.actRms - 4);
  const bgmRatioDefault = round1(clamp(1.8 + bgmLraExcess * 0.12, 1.8, 4.0));
  const bgmAtkDefault = Math.round(clamp(26 - bgmLraExcess * 0.6, 12, 26));
  const bgmRelDefault = Math.round(clamp(180 + bgmLraExcess * 5, 160, 280));

  const bgmDynState = mergeOverride(overrides, 'bgmdyn', {
    enabled: fl.bgmdyn,
    values: {
      thresholdDb: bgmThrDefault,
      ratio: bgmRatioDefault,
      attackMs: bgmAtkDefault,
      releaseMs: bgmRelDefault
    }
  });
  const bgmDynFx = {
    id: 'bgmdyn',
    stepLabel: 'Step 4 · 動態穩定',
    name: 'Dynamics（BGM 電平穩定）',
    recommended: fl.bgmdyn,
    enabled: bgmDynState.enabled,
    status: bgmDynState.enabled ? (fl.bgmdyn ? '建議' : '手動啟用') : '不需要',
    mode: 'Premiere Pro / Audition / 直接輸出',
    confidence: phaseLimited ? '低' : '中',
    why: phaseLimited
      ? '左右聲道負相關，已停用 mono 衍生動態建議'
      : fl.bgmdyn
      ? `BGM 響度落差 ${a.lra.toFixed(1)} dB（超出 ${THRESHOLDS.lraBgmThresholdDb} dB 基準 +${bgmLraExcess.toFixed(1)} dB），推算 Ratio ${bgmRatioDefault.toFixed(1)}:1 · Attack ${bgmAtkDefault} ms · Release ${bgmRelDefault} ms`
      : `BGM 響度落差 ${a.lra.toFixed(1)} dB 尚稱平穩`,
    controls: [
      { key: 'thresholdDb', label: '壓縮門檻', min: -36, max: -6, step: 1, unit: 'dB', value: bgmDynState.values.thresholdDb },
      { key: 'ratio', label: '壓縮比', min: 1.5, max: 5, step: 0.1, unit: ':1', value: bgmDynState.values.ratio },
      { key: 'attackMs', label: '啟動 Attack', min: 10, max: 40, step: 1, unit: 'ms', value: bgmDynState.values.attackMs },
      { key: 'releaseMs', label: '釋放 Release', min: 120, max: 350, step: 10, unit: 'ms', value: bgmDynState.values.releaseMs }
    ],
    params: bgmDynState.enabled ? [
      param('Compressor Threshold', `${bgmDynState.values.thresholdDb} dB`, '溫和壓抑特別大聲的樂段'),
      param('Ratio', `${bgmDynState.values.ratio.toFixed(1)}:1`, '依 BGM LRA 起伏幅度連續推算，保留音樂張力'),
      param('Attack / Release', `${Math.round(bgmDynState.values.attackMs)} ms / ${Math.round(bgmDynState.values.releaseMs)} ms`, '配合節奏避免抽吸感'),
      param('MakeUp Gain', '0 dB', '整體電平依所選 BGM 輸出電平模式或時間軸統一對齊')
    ] : [param('Effect Enabled', 'Off', '動態已平穩，保持關閉即可')],
    steps: bgmDynState.enabled ? [
      '於 BGM 軌掛載 Dynamics 並啟用 Compressor',
      `設 Threshold ${bgmDynState.values.thresholdDb} dB / Ratio ${bgmDynState.values.ratio.toFixed(1)}:1 / Attack ${Math.round(bgmDynState.values.attackMs)} ms / Release ${Math.round(bgmDynState.values.releaseMs)} ms / MakeUp 0 dB`
    ] : ['無需壓縮 BGM 動態。']
  };

  return {
    flags: {
      hp: hpFx.enabled,
      maskeq: maskFx.enabled,
      stereoexp: stereoFx.enabled,
      bgmdyn: bgmDynFx.enabled,
      duck: true
    },
    levelPlan,
    effects: [hpFx, maskFx, stereoFx, bgmDynFx],
    effectiveSettings: {
      hp: { enabled: hpFx.enabled, hpFreqHz: hpState.values.hpFreqHz },
      maskeq: { enabled: maskFx.enabled, ...maskState.values },
      stereoexp: { enabled: stereoFx.enabled, widthPct: stereoState.values.widthPct },
      bgmdyn: { enabled: bgmDynFx.enabled, ...bgmDynState.values },
      levelMode: levelPlan.mode,
      applyLoudnessTrim: levelPlan.applyLoudnessTrim,
      targetLufs: levelPlan.targetLufs,
      previewGainDb: levelPlan.previewGainDb,
      limiterCeilingDbtp: getEffectiveTp(settings.platform || PLATFORM_PRESETS.youtube, settings.outFmt || 'wav')
    }
  };
}

// ===== Structured PR / AU Timeline Ducking Reference Builder =====
// Synchronizes with BGM independent export level mode ('keep' | 'reference' | 'bed') so editors never double-attenuate.
export function buildMixPlan(va, ba, settings = {}, overrides = {}) {
  const platform = settings.platform || PLATFORM_PRESETS.youtube;
  const dm = DUCK_MATRIX[settings.duckType] || DUCK_MATRIX.vlog;
  const alignMode = settings.mixAlignMode || 'target'; // 'target' | 'raw'
  const bgmLevelMode = BGM_LEVEL_MODES[settings.bgmLevelMode] ? settings.bgmLevelMode : 'keep';
  const bgmModeMeta = BGM_LEVEL_MODES[bgmLevelMode];

  const attMid = Math.round((dm.attMin + dm.attMax) / 2);
  const atkMid = Math.round((dm.atkMin + dm.atkMax) / 2);
  const relMid = Math.round((dm.relMin + dm.relMax) / 2);

  const voiceRefLufs = alignMode === 'raw' ? va.kwRms : platform.targetLufs;
  const exportedBgmLufs = bgmLevelMode === 'reference'
    ? round1(voiceRefLufs)
    : bgmLevelMode === 'bed'
    ? round1(voiceRefLufs + attMid)
    : round1(ba.kwRms);

  const defaultBaseGain = bgmLevelMode === 'keep' ? round1(voiceRefLufs - ba.kwRms) : 0;
  const defaultDuckAmount = bgmLevelMode === 'bed' ? 0 : attMid;

  const ov = overrides?.duck?.values || {};
  const bgmBaseGainDb = ov.bgmBaseGainDb !== undefined ? ov.bgmBaseGainDb : defaultBaseGain;
  const duckAmountDb = ov.duckAmountDb !== undefined ? ov.duckAmountDb : defaultDuckAmount;
  const attackMs = ov.attackMs !== undefined ? ov.attackMs : atkMid;
  const releaseMs = ov.releaseMs !== undefined ? ov.releaseMs : relMid;
  const sensitivity = ov.sensitivity !== undefined ? ov.sensitivity : 50;

  const targetBgmNoSpeech = round1(exportedBgmLufs + bgmBaseGainDb);
  const duckedBgmLufs = round1(targetBgmNoSpeech + duckAmountDb);
  const cross = evaluateCrossTrackMasking(va, ba);

  const gainNote = bgmLevelMode === 'keep'
    ? `將 BGM 從 ${ba.kwRms.toFixed(1)} LUFS 調整至無對白基準 ${targetBgmNoSpeech.toFixed(1)} LUFS`
    : bgmLevelMode === 'reference'
    ? `匯出 BGM WAV 已自動對齊 ${exportedBgmLufs.toFixed(1)} LUFS，拖入時間軸可直接設 0.0 dB`
    : `匯出 BGM WAV 已直接壓低至對白墊底 ${exportedBgmLufs.toFixed(1)} LUFS，拖入時間軸直接設 0.0 dB`;

  const duckNote = bgmLevelMode === 'bed' && duckAmountDb === 0
    ? 'BGM 匯出檔已在對白墊底電平，免再開 Ducking 防重複衰減（若需無對白段自動拉回，請改選「對齊無對白基準」匯出）'
    : `對白段落 BGM 約 ${duckedBgmLufs.toFixed(1)} LUFS，只套用一次衰減（建議範圍 ${dm.attMin} ~ ${dm.attMax} dB）`;

  const duckFx = {
    id: 'duck',
    stepLabel: 'PR / AU 時間軸參考 · 分軌對齊與 Ducking',
    name: `Essential Sound · Duck Audio（${dm.label}）`,
    recommended: true,
    enabled: true,
    status: bgmLevelMode === 'bed' ? '免重複 Duck' : '建議',
    mode: `${bgmModeMeta.short} · ${alignMode === 'target' ? '對齊人聲調音目標' : '對齊原始人聲'}`,
    confidence: '中高',
    why: bgmLevelMode === 'bed'
      ? `獨立輸出的 BGM WAV 已預先壓低至 ${exportedBgmLufs.toFixed(1)} LUFS（對白墊底電平）；進 PR / AU 直接擺放於時間軸 0 dB 即可，無需重複套用 Duck Amount`
      : bgmLevelMode === 'reference'
      ? `獨立輸出的 BGM WAV 已對齊無對白基準 ${exportedBgmLufs.toFixed(1)} LUFS；進 PR / AU 免調基礎增益，僅設一次 Duck ${duckAmountDb} dB 至 ${duckedBgmLufs.toFixed(1)} LUFS`
      : `獨立輸出的 BGM WAV 保留原曲 ${exportedBgmLufs.toFixed(1)} LUFS；進 PR / AU 先調 Track/Clip Gain ${bgmBaseGainDb >= 0 ? '+' : ''}${bgmBaseGainDb.toFixed(1)} dB，再設一次 Duck ${duckAmountDb} dB 至 ${duckedBgmLufs.toFixed(1)} LUFS`,
    controls: [
      { key: 'bgmBaseGainDb', label: '時間軸基礎增益', min: -24, max: 18, step: 0.5, unit: 'dB', value: bgmBaseGainDb },
      { key: 'duckAmountDb', label: '對白避讓量', min: -30, max: 0, step: 1, unit: 'dB', value: duckAmountDb },
      { key: 'attackMs', label: '反應時間 Attack', min: 5, max: 80, step: 5, unit: 'ms', value: attackMs },
      { key: 'releaseMs', label: '恢復時間 Release', min: 150, max: 800, step: 25, unit: 'ms', value: releaseMs }
    ],
    params: [
      param('BGM 匯出電平模式', `${bgmModeMeta.label}（約 ${exportedBgmLufs.toFixed(1)} LUFS）`, '與上方 BGM 獨立輸出設定同步，避免進剪輯軟體後重複加減增益'),
      param('人聲參考基準', alignMode === 'target' ? `人聲調音目標（${platform.targetLufs} LUFS）` : `原始人聲響度（${va.kwRms.toFixed(1)} LUFS）`, '確保人聲分軌 WAV 與時間軸 BGM 電平一致'),
      param('PR / AU BGM Base Gain', `${bgmBaseGainDb >= 0 ? '+' : ''}${bgmBaseGainDb.toFixed(1)} dB`, gainNote),
      param('Tag Clip As / Duck Against', bgmLevelMode === 'bed' && duckAmountDb === 0 ? '選用（可不開啟）' : 'Music / Dialogue', '於 Essential Sound 標記 BGM 為 Music 並針對 Dialogue 避讓'),
      param('Duck Amount', `${duckAmountDb} dB`, duckNote),
      param('Attack / Release', `${attackMs} ms / ${releaseMs} ms`, `建議範圍 Attack ${dm.atkMin}~${dm.atkMax}ms、Release ${dm.relMin}~${dm.relMax}ms`),
      param('Sensitivity / Fade', `${sensitivity} / 500 ms`, '依素材對白密度微調偵測靈敏度')
    ],
    steps: bgmLevelMode === 'bed'
      ? [
          '分別於上方獨立匯出人聲 WAV 與「對白墊底電平」BGM WAV，各自匯入 PR / AU 時間軸自由裁切與對齊起訖點',
          `BGM 匯出檔已落於約 ${exportedBgmLufs.toFixed(1)} LUFS，時間軸 Track/Clip Gain 維持 0.0 dB 且不需再套用 Ducking`,
          '若希望無對白橋段自動拉大音樂，請回 BGM 面板改選「對齊無對白基準」匯出並改由 PR / AU 執行 Ducking'
        ]
      : [
          '分別於上方獨立匯出人聲 WAV 與 BGM WAV，匯入 PR / AU 時間軸後可自由錯開進場點、裁切或循環 BGM',
          bgmLevelMode === 'reference'
            ? `步驟一：BGM 匯出檔已對齊 ${exportedBgmLufs.toFixed(1)} LUFS，PR / AU 中 BGM Base Gain 維持 0.0 dB`
            : `步驟一：於 PR / AU 調整 BGM Base Gain ${bgmBaseGainDb >= 0 ? '+' : ''}${bgmBaseGainDb.toFixed(1)} dB，使無對白段對齊 ${targetBgmNoSpeech.toFixed(1)} LUFS`,
          `步驟二：於 Essential Sound 套用 Duck Audio（Amount ${duckAmountDb} dB / Attack ${attackMs} ms / Release ${releaseMs} ms），對白段降至約 ${duckedBgmLufs.toFixed(1)} LUFS`
        ]
  };

  return {
    alignMode,
    bgmLevelMode,
    bgmModeMeta,
    voiceRefLufs,
    exportedBgmLufs,
    targetBgmNoSpeech,
    duckedBgmLufs,
    bgmBaseGainDb,
    duckAmountDb,
    attackMs,
    releaseMs,
    sensitivity,
    crossTrack: cross,
    dm,
    effects: [duckFx]
  };
}

// ===== Track Status & Clean Report Builder =====
export function trackStatus(diags) {
  if (diags.some(d => d.lvl === 'severe')) return '有風險';
  if (diags.some(d => d.lvl === 'mid')) return '可改善';
  return '未見明顯風險';
}

export function buildTrackReport(trackId, state) {
  const label = trackId === 'voice' ? '人聲 Voice' : 'BGM 配樂';
  const session = state.tracks[trackId];
  if (!session || !session.analysis) {
    return { trackId, label, ready: false, status: '尚未分析', issues: [], measurements: [], effects: [] };
  }
  const a = session.analysis;
  const settings = state.settings;
  const otherVoice = trackId === 'bgm' ? state.tracks.voice?.analysis || null : null;
  const diags = trackId === 'voice' ? diagVoice(a, settings) : diagBgm(a, settings, otherVoice);
  const chain = trackId === 'voice'
    ? buildVoiceChain(a, settings, session.overrides)
    : buildBgmChain(a, settings, session.overrides, otherVoice);
  const effTp = getEffectiveTp(settings.platform, settings.outFmt);
  const order = trackId === 'voice' ? VOICE_CHAIN_ORDER : BGM_CHAIN_ORDER;

  return {
    trackId,
    label,
    ready: true,
    filename: session.filename,
    status: trackStatus(diags),
    ...(a.channelCaveat ? { channelCaveat: a.channelCaveat } : {}),
    priority: order.map(n => n.label).join(' → '),
    measurements: [
      { kind: 'Estimated', name: 'Integrated Loudness', value: `${a.kwRms.toFixed(1)} LUFS` },
      { kind: 'Estimated', name: 'Estimated True Peak', value: `${a.tpDb.toFixed(1)} dBTP` },
      { kind: 'Estimated', name: 'RMS Range', value: `${a.lra.toFixed(1)} dB` },
      { kind: 'Reference Target', name: 'Target Loudness', value: `${settings.platform.targetLufs} LUFS` },
      { kind: 'Reference Target', name: 'Target Peak Ceiling', value: `${effTp} dBTP` }
    ],
    issues: diags.map(d => `[${d.lvl}] ${d.title}`),
    effects: chain.effects,
    lastExport: session.lastExport || null
  };
}

export function buildReportData(state) {
  const tracks = ['voice', 'bgm'].map(id => buildTrackReport(id, state));
  const ready = tracks.filter(t => t.ready);
  const allIssues = ready.flatMap(t => t.issues).filter(Boolean);
  const worst = ready.some(t => t.status === '有風險') ? '有風險'
    : ready.some(t => t.status === '可改善') ? '可改善'
    : ready.length ? '未見明顯風險' : '尚未分析';

  const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
  const bgmModeMeta = BGM_LEVEL_MODES[state.settings.bgmLevelMode] || BGM_LEVEL_MODES.keep;
  const report = {
    meta: {
      title: 'PR/AU 分軌調音與時間軸設定報告',
      appVersion: APP_VERSION,
      appUpdatedAt: APP_UPDATED_AT,
      generatedAt: new Date().toLocaleString('zh-TW'),
      platform: state.settings.platform.label,
      targetLufs: `${state.settings.platform.targetLufs} LUFS`,
      peakCeiling: `${effTp} dBTP`,
      bgmLevelMode: bgmModeMeta.label,
      outputFormat: state.settings.outFmt === 'lossy' ? '有損壓縮 MP3/AAC（較嚴格峰值餘裕）' : '無損 PCM / WAV'
    },
    summary: {
      status: worst,
      mainIssues: allIssues.slice(0, 3),
      priority: ready.map(t => `${t.label}: ${t.priority}`).join(' / ') || '請先上傳音訊'
    },
    tracks
  };

  if (state.tracks.voice?.analysis && state.tracks.bgm?.analysis) {
    const mixPlan = buildMixPlan(
      state.tracks.voice.analysis,
      state.tracks.bgm.analysis,
      state.settings,
      state.mixOverrides
    );
    report.mix = { ready: true, plan: mixPlan, effects: mixPlan.effects };
  } else {
    report.mix = { ready: false, note: '人聲與 BGM 都完成分析後，將提供雙軌頻譜比對與 PR / AU 時間軸 Ducking 設定建議' };
  }
  return report;
}

export function formatReportText(state) {
  const r = buildReportData(state);
  let t = `${r.meta.title}\n工具版本：v${r.meta.appVersion} · 更新 ${r.meta.appUpdatedAt}\n產生時間：${r.meta.generatedAt}\n目標平台：${r.meta.platform}\nReference Target：${r.meta.targetLufs} / ${r.meta.peakCeiling}\nBGM 匯出電平模式：${r.meta.bgmLevelMode}\n輸出格式：${r.meta.outputFormat}\n${'='.repeat(48)}\n\n`;
  t += `[總結建議]\n整體狀態：${r.summary.status}\n主要問題：${r.summary.mainIssues.join('；') || '尚未發現明顯問題'}\n處理順序：${r.summary.priority}\n\n`;

  r.tracks.forEach(track => {
    t += `[${track.label}] ${track.ready ? track.filename : '尚未上傳'}\n${'-'.repeat(38)}\n`;
    if (!track.ready) {
      t += '尚未上傳分析\n\n';
      return;
    }
    const analysis = state.tracks[track.trackId]?.analysis;
    t += `狀態：${track.status}\n`;
    if (track.channelCaveat) t += `多聲道注意：${track.channelCaveat}\n`;
    if (analysis?.stereo?.corr < 0) {
      t += '注意：頻譜、ZCR 與噪音指標來自 mono downmix；因左右聲道負相關，這些指標信心降低。\n';
    }
    if (analysis && analysis.noiseFloorReliable === false) {
      t += `注意：${analysis.noiseFloorCaveat}\n`;
    }
    t += '估算摘要：\n';
    track.measurements.forEach(m => { t += `- ${m.kind}｜${m.name}: ${m.value}\n`; });
    if (track.lastExport?.afterStats) {
      const af = track.lastExport.afterStats;
      const modeTag = track.lastExport.modeLabel ? `｜${track.lastExport.modeLabel}` : '';
      t += `最近一次獨立輸出 WAV 實測（${track.lastExport.filename}${modeTag}）：${af.kwRms.toFixed(1)} LUFS / ${af.tpDb.toFixed(1)} dBTP\n`;
    }
    t += '問題摘要：\n';
    track.issues.forEach(i => { t += `- ${i}\n`; });
    t += '效果鏈設定：\n';
    track.effects.forEach(f => {
      t += `\n■ ${f.name}\n`;
      t += `  狀態：${f.status}　模式：${f.mode}　信心：${f.confidence}\n`;
      t += `  目的：${stripHtml(f.why)}\n`;
      f.params.forEach(p => { t += `  - ${p.name}: ${p.value}（${p.kind}｜${stripHtml(p.note)}）\n`; });
      (f.steps || []).forEach((s, i) => { t += `  ${i + 1}. ${stripHtml(s)}\n`; });
    });
    t += '\n';
  });

  t += `[PR / AU 時間軸 Ducking 參考]\n${'-'.repeat(38)}\n`;
  if (!r.mix.ready) {
    t += `${r.mix.note}\n`;
  } else {
    r.mix.effects.forEach(f => {
      t += `■ ${f.name}\n`;
      f.params.forEach(p => { t += `  - ${p.name}: ${p.value}（${p.kind}｜${stripHtml(p.note)}）\n`; });
    });
  }
  t += '\n附註：Estimated 數值為瀏覽器端近似分析；獨立輸出之分軌 WAV 已經過 Look-Ahead Limiter 與響度驗證，最終發布前仍建議以耳機複核。\n';
  return t;
}

export function makeTestAnalysis(overrides = {}) {
  const defaultBands = {
    rumble: 0.03,
    bass: 0.16,
    lowMid: 0.12,
    mid: 0.18,
    presence: 0.06,
    sibilance: 0.03,
    hiss: 0.02,
    vocalOverlap: 0.22,
    pkRumble: 63,
    pkMuddy: 315,
    pkPresence: 2500,
    pkSibilance: 6300
  };
  const bins = 256;
  const min = new Float32Array(bins);
  const max = new Float32Array(bins);
  const nearPeak = new Uint8Array(bins);
  for (let i = 0; i < bins; i++) {
    const env = 0.2 + 0.45 * Math.abs(Math.sin(i * 0.17)) * (0.6 + 0.4 * Math.cos(i * 0.05));
    min[i] = -env;
    max[i] = env;
  }
  return {
    sr: 48000,
    ch: 2,
    dur: 30,
    smpPkDb: -6,
    tpDb: -5.5,
    kwRms: -19,
    noiseFloor: -62,
    noiseFloorReliable: true,
    noiseFloorCaveat: '',
    pauseSeparationDb: 26,
    medianDb: -36,
    actRms: -18,
    overallRms: -25,
    snr: 44,
    crest: 13,
    peakToLoudness: 13,
    lra: 8,
    nearPeakCount: 0,
    dcOffset: 0.001,
    silentRatio: 0.22,
    zcr: 4200,
    stereo: { corr: 0.6, width: 0.2 },
    bands: { ...defaultBands, ...(overrides.bands || {}) },
    specRatio: overrides.specRatio || Array.from({ length: T3.length }, () => 1 / T3.length),
    specEnergy: overrides.specEnergy || Array.from({ length: T3.length }, () => 1),
    pSib: -22,
    sfm8k: 0.25,
    waveform: overrides.waveform || { min, max, nearPeak, bins },
    ...overrides,
    bands: { ...defaultBands, ...(overrides.bands || {}) }
  };
}
