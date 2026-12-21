import {
  APP_UPDATED_AT,
  APP_VERSION,
  BGM_CHAIN_ORDER,
  DEFAULT_PLATFORM_KEY,
  DEFAULT_QC_MODE,
  DENOISE_FOCUS_BUTTONS,
  DUCK_MATRIX,
  PLATFORM_PRESETS,
  PR_V26_LIMITS,
  QC_MODES,
  SAFE_MODE_CAPS,
  T3,
  THRESHOLDS,
  VOICE_CHAIN_ORDER,
  clamp,
  round1
} from '../config.js';
import { resolveProblemMarkers } from '../dsp/analysis-core.js';

export const monoDerivedReliable = a => !a?.stereo || a.stereo.corr >= 0;
export const peakToLoudness = a => a?.peakToLoudness ?? a?.crest ?? 0;

export function getEffectiveTp(platform = PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY], outFmt = 'wav') {
  const raw = outFmt === 'lossy' ? Math.min(platform.targetTp, -1.0) : platform.targetTp;
  return round1(clamp(raw, PR_V26_LIMITS.hardLimiter.maxAmpMinDb, PR_V26_LIMITS.hardLimiter.maxAmpMaxDb));
}

export function getAirGainMax(outFmt = 'wav') {
  return outFmt === 'lossy' ? SAFE_MODE_CAPS.voiceEqAirBoostLossyMaxDb : SAFE_MODE_CAPS.voiceEqAirBoostMaxDb;
}

export function pickHpSlope(preferredDb) {
  const slopes = PR_V26_LIMITS.parametricEq.hpSlopes;
  let best = slopes[0];
  let minDist = Math.abs(preferredDb - best);
  for (const s of slopes) {
    const d = Math.abs(preferredDb - s);
    if (d < minDist) {
      minDist = d;
      best = s;
    }
  }
  return best;
}

/**
 * Split required voice loudness adjustment between pre-slot Audio Gain (Adjust Gain by)
 * and Slot 3 Dynamics MakeUp, respecting PR v26 hard bounds (MakeUp >= 0 and <= 24 dB,
 * Audio Gain in [-96, +96] dB) while prioritizing Audio Gain for ultra-quiet sources.
 */
export function computeVoiceGainSplit(a, targetLufs, effTp) {
  const agLim = PR_V26_LIMITS.audioGain;
  const dynLim = PR_V26_LIMITS.dynamics;
  const rawDelta = round1(targetLufs - a.kwRms);
  const maxSafeGain = round1(effTp - a.tpDb - THRESHOLDS.peakSafetyMarginDb);

  let cgRaw = rawDelta > maxSafeGain ? maxSafeGain : rawDelta;
  let residualRaw = round1(rawDelta - cgRaw);
  let prioritizedAudioGain = false;

  // Never push negative gain into Compressor MakeUp; attenuate cleanly via Audio Gain.
  if (residualRaw < 0) {
    cgRaw = rawDelta;
    residualRaw = 0;
  }

  // Ultra-quiet audio (e.g. -42 / -50 LUFS): prioritize Audio Gain for the main loudness gap
  // instead of stuffing excessive makeup gain into Dynamics / Limiter.
  const makeUpSoftCap = 12;
  if (residualRaw > makeUpSoftCap) {
    cgRaw = round1(rawDelta - makeUpSoftCap);
    prioritizedAudioGain = true;
  }

  const clipGainDb = round1(clamp(cgRaw, agLim.minDb, agLim.maxDb));
  const makeUpDb = round1(clamp(Math.max(0, rawDelta - clipGainDb), dynLim.makeUpMinDb, dynLim.makeUpMaxDb));
  const gainCapped = !prioritizedAudioGain && rawDelta > maxSafeGain + 0.05 && makeUpDb > 0.05;

  return {
    rawDelta,
    maxSafeGain,
    clipGainDb,
    makeUpDb,
    gainCapped,
    prioritizedAudioGain
  };
}

export function stripHtml(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function param(name, value, note) {
  return { name, value, note: note || '' };
}

function formatSecBrief(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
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
 * True cross-track spectral masking evaluation when both Step 1 Voice and Step 2 BGM analyses are available.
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
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const effTp = getEffectiveTp(platform, settings.outFmt || 'wav');
  const d = [];
  if (a.smpPkDb >= THRESHOLDS.nearFullScaleDb) {
    d.push({
      title: '接近滿刻度（削波風險）',
      lvl: 'mid',
      desc: `Sample Peak ${a.smpPkDb.toFixed(1)} dBFS / Estimated True Peak ${a.tpDb.toFixed(1)} dBTP，偵測到 ${a.nearPeakCount} 個接近滿刻度樣本。建議先在時間軸檢查紅色爆音標記，再由 Slot 5 Hard Limiter 鎖定 ${effTp.toFixed(1)} dB。`
    });
  } else if (a.tpDb > effTp) {
    d.push({
      title: 'Estimated True Peak 過高（跨樣本爆音風險）',
      lvl: 'mid',
      desc: `Estimated True Peak ${a.tpDb.toFixed(1)} dBTP 超過目前目標上限 ${effTp.toFixed(1)} dBTP，建議依下方 Slot 5 Hard Limiter 鎖定 Maximum Amplitude ${effTp.toFixed(1)} dB。`
    });
  }
  if (Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetLight) {
    d.push({
      title: 'DC Offset 直流偏移',
      lvl: Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetMid ? 'mid' : 'light',
      desc: `DC Offset 值 ${a.dcOffset.toFixed(4)}，可能造成剪輯點爆音或壓縮誤判；建議開啟高通濾波（HP）或在 Audition 執行 DC Offset Correction。`
    });
  }
  if (a.stereo) {
    if (a.stereo.corr < 0) {
      d.push({
        title: '立體聲相位反相',
        lvl: a.stereo.corr < -0.3 ? 'severe' : 'mid',
        desc: `相關係數 ${a.stereo.corr.toFixed(2)} 為負值，混為單聲道時可能出現能量抵消，已停用依賴 mono downmix 的降噪、EQ 與齒音建議。`
      });
    } else if (a.stereo.corr > THRESHOLDS.stereoNarrowCorr && a.stereo.width < THRESHOLDS.stereoNarrowWidth) {
      d.push({
        title: '立體聲場極窄（近似單聲道）',
        lvl: 'light',
        desc: `相關係數 ${a.stereo.corr.toFixed(2)}，左右聲道幾乎重疊；此特性對人聲通常正常，BGM 則可依需求微調聲場。`
      });
    }
  }
  return d;
}

export function diagVoice(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const effTp = getEffectiveTp(platform, settings.outFmt || 'wav');
  const tgt = platform.targetLufs;
  const d = diagCommon(a, settings);

  if (a.speechSegmentWarning && (a.segmentSpreadLu ?? 0) >= THRESHOLDS.segmentSpreadWarnLu) {
    d.push({
      title: '段落音量落差過大（建議先剪開調 Clip Gain）',
      lvl: 'severe',
      desc: `段落音量落差過大（約 ${a.segmentSpreadLu.toFixed(1)} dB），整軌套用單一 Audio Gain 容易讓大聲段過壓、小聲段仍太小；建議先在 PR 時間軸將明顯偏小／偏大段落剪開單獨調 Clip Gain，再套用軌道效果。`
    });
  }

  if (a.kwRms < tgt - THRESHOLDS.targetToleranceDb) {
    const diff = tgt - a.kwRms;
    d.push({
      title: '人聲音量不足',
      lvl: diff > THRESHOLDS.loudnessSevereDiffDb ? 'severe' : 'mid',
      desc: `實測 Integrated Loudness ${a.kwRms.toFixed(1)} LUFS，低於 ${platform.label} 目標 ${tgt} LUFS（差距 ${diff.toFixed(1)} dB）。`
    });
  } else if (a.kwRms > tgt + THRESHOLDS.targetToleranceDb) {
    d.push({
      title: '人聲音量過高',
      lvl: a.kwRms > tgt + THRESHOLDS.loudnessHighSevereDiffDb ? 'severe' : 'mid',
      desc: `實測 Integrated Loudness ${a.kwRms.toFixed(1)} LUFS，高於目標 ${tgt} LUFS，需適度降增益。`
    });
  }

  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false && a.noiseReliable !== false;
  const estTotalBoostDb = Math.max(0, round1(tgt - a.kwRms));
  const projectedNoiseFloor = noiseReliable ? round1(a.noiseFloor + estTotalBoostDb) : a.noiseFloor;
  const activeLevel = Number.isFinite(a.actRms) ? a.actRms : a.kwRms;
  const snrDb = noiseReliable ? round1(activeLevel - a.noiseFloor) : 99;

  if (monoSafe && !noiseReliable) {
    d.push({
      title: '缺少純靜音停頓（底噪估算低信心）',
      lvl: 'light',
      desc: a.noiseFloorCaveat || '素材幾乎沒有明顯停頓，第 10 百分位反映的是語音能量而非環境底噪；已略過 DeNoise 避免誤傷人聲。'
    });
  } else if (monoSafe && a.noiseFloor > THRESHOLDS.noiseBaseDbfs) {
    const ov = a.noiseFloor - THRESHOLDS.noiseBaseDbfs;
    d.push({
      title: '背景雜音顯著',
      lvl: ov > 20 ? 'severe' : ov > 10 ? 'mid' : 'light',
      desc: `估算底噪 ${a.noiseFloor.toFixed(1)} dBFS 高於基準 ${THRESHOLDS.noiseBaseDbfs} dBFS（SNR ≈ ${snrDb.toFixed(1)} dB），建議啟用 Slot 1 DeNoise。`
    });
  } else if (monoSafe && (projectedNoiseFloor > THRESHOLDS.projectedNoiseWarnDbfs || snrDb < THRESHOLDS.voiceSnrWarnDb)) {
    const byBoost = projectedNoiseFloor > THRESHOLDS.projectedNoiseWarnDbfs && estTotalBoostDb > 0;
    d.push({
      title: byBoost ? '增益後底噪放大風險' : '訊噪比偏低（底噪相對於語音明顯）',
      lvl: projectedNoiseFloor > SAFE_MODE_CAPS.severeNoiseFloorDbfs ? 'mid' : 'light',
      desc: byBoost
        ? `原始底噪約 ${a.noiseFloor.toFixed(1)} dBFS，套用增益 +${estTotalBoostDb.toFixed(1)} dB 後將放大至約 ${projectedNoiseFloor.toFixed(1)} dBFS（SNR ≈ ${snrDb.toFixed(1)} dB），建議於 Slot 1 先降噪。`
        : `估算訊噪比僅 ${snrDb.toFixed(1)} dB（低於 ${THRESHOLDS.voiceSnrWarnDb} dB，原始底噪 ${a.noiseFloor.toFixed(1)} dBFS），建議於 Slot 1 先降噪。`
    });
  }

  if (peakToLoudness(a) > THRESHOLDS.plrThresholdDb) {
    d.push({
      title: '瞬間峰值落差偏大（PLR-like）',
      lvl: peakToLoudness(a) > THRESHOLDS.plrSevereDb ? 'severe' : 'mid',
      desc: `峰值與響度差達 ${peakToLoudness(a).toFixed(1)} dB，建議在 Slot 3 Dynamics 勾選 Compressor 平穩音量。`
    });
  }

  const gainSplit = computeVoiceGainSplit(a, tgt, effTp);
  if (gainSplit.gainCapped) {
    d.push({
      title: '前置 Audio Gain 削波風險',
      lvl: 'severe',
      desc: `達標需 +${gainSplit.rawDelta.toFixed(1)} dB，但原檔峰值已達 ${a.tpDb.toFixed(1)} dBTP。已將 Audio Gain 限制於 ${gainSplit.clipGainDb >= 0 ? '+' : ''}${gainSplit.clipGainDb.toFixed(1)} dB，剩餘 +${gainSplit.makeUpDb.toFixed(1)} dB 轉由 Slot 3 Compressor MakeUp 補足。`
    });
  } else if (gainSplit.prioritizedAudioGain) {
    d.push({
      title: '極小聲素材需優先前置補齊電平',
      lvl: 'severe',
      desc: `實測僅 ${a.kwRms.toFixed(1)} LUFS（距目標差 +${gainSplit.rawDelta.toFixed(1)} dB），已優先將主要增益 +${gainSplit.clipGainDb.toFixed(1)} dB 交由前置 Audio Gain 處理，Slot 3 MakeUp 僅負擔 +${gainSplit.makeUpDb.toFixed(1)} dB。`
    });
  }

  if (monoSafe && a.lra > THRESHOLDS.lraVoiceThresholdDb) {
    d.push({
      title: '句間音量落差過大（LRA-like）',
      lvl: 'mid',
      desc: `各句電平落差約 ${a.lra.toFixed(1)} dB，句子間忽大忽小，建議加大 Slot 3 Dynamics 壓縮比。`
    });
  }
  if (monoSafe && a.bands.rumble > THRESHOLDS.rumbleVoiceRatio) {
    d.push({
      title: '低頻隆隆聲（Rumble）',
      lvl: a.bands.rumble > THRESHOLDS.rumbleVoiceMidRatio ? 'mid' : 'light',
      desc: `20–80Hz 能量佔比 ${(a.bands.rumble * 100).toFixed(1)}%（峰值 ${a.bands.pkRumble} Hz），建議於 Slot 4 Parametric EQ 開啟 HP 低切。`
    });
  }
  if (monoSafe && a.bands.lowMid > THRESHOLDS.lowMidVoiceRatio) {
    d.push({
      title: '中低頻濁厚（Muddiness）',
      lvl: 'light',
      desc: `200–400Hz 能量佔比 ${(a.bands.lowMid * 100).toFixed(1)}%（峰值 ${a.bands.pkMuddy} Hz），建議於 Slot 4 Band 2 適度削減提升清晰度。`
    });
  }
  if (monoSafe && a.bands.presence < THRESHOLDS.presenceVoiceMinRatio) {
    d.push({
      title: '聲音悶、缺乏臨場感',
      lvl: 'light',
      desc: `2–5kHz 臨場頻段能量僅 ${(a.bands.presence * 100).toFixed(1)}%，建議於 Slot 4 Band 4 在 ${a.bands.pkPresence} Hz 附近適度提亮。`
    });
  }
  if (monoSafe && a.bands.hiss > THRESHOLDS.hissRatio) {
    d.push({
      title: '高頻噪音／嘶聲',
      lvl: a.bands.hiss > THRESHOLDS.hissMidRatio ? 'mid' : 'light',
      desc: `8kHz 以上能量佔比 ${(a.bands.hiss * 100).toFixed(1)}%，可能來自麥克風底噪，已避開高頻推升並交由 DeNoise 處理。`
    });
  }
  if (monoSafe && a.bands.sibilance > THRESHOLDS.sibilanceRatio) {
    d.push({
      title: '齒音過重（Sibilance）',
      lvl: a.bands.sibilance > THRESHOLDS.sibilanceMidRatio ? 'mid' : 'light',
      desc: `5–8kHz 齒音頻段佔比 ${(a.bands.sibilance * 100).toFixed(1)}%（峰值 ${a.bands.pkSibilance} Hz），建議開啟 Slot 2 DeEsser。`
    });
  }
  if (monoSafe && a.zcr > THRESHOLDS.zcrHighPerSec) {
    d.push({
      title: '零交叉率偏高',
      lvl: 'light',
      desc: `每秒零交叉次數 ${Math.round(a.zcr).toLocaleString()}，高於常見語音範圍（3000–8000/s），請用波形播放確認是否有高頻干擾。`
    });
  }
  if (d.length === 0) {
    d.push({
      title: '目前未見明顯聲學問題',
      lvl: 'light',
      desc: '音檔量測指標均在健康區間，僅需掛載 Slot 5 Hard Limiter 鎖定目標峰值上限即可。'
    });
  }
  return d;
}

export function diagBgm(a, settings = {}, voiceAnalysis = null) {
  const d = diagCommon(a, settings);
  const monoSafe = monoDerivedReliable(a);
  const cross = evaluateCrossTrackMasking(voiceAnalysis, a);

  if (!voiceAnalysis) {
    d.push({
      title: '尚未完成步驟 1 人聲基準（單軌估算模式）',
      lvl: 'light',
      desc: '目前尚未匯入人聲，已先依所選目標響度推算 Track Fader 壓低量；補齊步驟 1 人聲後將自動升級為雙軌頻譜交叉比對。'
    });
  }

  if (cross && (cross.hasLowMidClash || cross.hasVocalCoreClash)) {
    const clashBands = [];
    if (cross.hasLowMidClash) clashBands.push(`中低頻 ${cross.lowMidPeakFc}Hz`);
    if (cross.hasVocalCoreClash) clashBands.push(`人聲核心 ${cross.vocalCorePeakFc}Hz`);
    d.push({
      title: '雙軌頻譜重疊（人聲 × BGM 遮蔽風險）',
      lvl: cross.hasVocalCoreClash ? 'mid' : 'light',
      desc: `已與步驟 1 人聲交叉比對，發現於 ${clashBands.join('、')} 能量重疊明顯，建議於 BGM Slot 1 Parametric EQ 挖讓該頻段。`
    });
  } else if (monoSafe && a.bands.vocalOverlap > THRESHOLDS.bgmMaskHeuristicRatio) {
    d.push({
      title: 'BGM 語音頻帶能量偏高（單軌推測）',
      lvl: 'light',
      desc: `BGM 的 250–4000Hz 佔比 ${(a.bands.vocalOverlap * 100).toFixed(1)}%；在未比對人聲前已先提供保守避讓 EQ 建議。`
    });
  }

  if (monoSafe && a.bands.rumble > THRESHOLDS.rumbleBgmRatio) {
    d.push({
      title: 'BGM 次低頻堆積',
      lvl: a.bands.rumble > THRESHOLDS.rumbleBgmMidRatio ? 'mid' : 'light',
      desc: `20–80Hz 能量佔比 ${(a.bands.rumble * 100).toFixed(1)}%，與人聲混音時容易混濁，建議 Slot 1 Parametric EQ 開啟 HP 低切。`
    });
  }
  if (monoSafe && a.lra > THRESHOLDS.lraBgmThresholdDb) {
    d.push({
      title: 'BGM 動態起伏過大',
      lvl: 'light',
      desc: `響度落差約 ${a.lra.toFixed(1)} dB，段落間音量起伏明顯，建議於 Slot 2 Dynamics 溫和壓縮後再配合 Track Fader。`
    });
  }
  if (d.length === 0) {
    d.push({
      title: 'BGM 頻譜與動態良好',
      lvl: 'light',
      desc: '未見明顯頻譜衝突或過劇起伏，依上方 Track Fader 建議壓低配樂電平即可襯托人聲。'
    });
  }
  return d;
}

// ===== Flags =====
export function voiceFlags(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false && a.noiseReliable !== false;
  const delta = platform.targetLufs - a.kwRms;
  const estTotalBoostDb = Math.max(0, round1(delta));
  const projectedNoiseFloor = noiseReliable ? round1(a.noiseFloor + estTotalBoostDb) : a.noiseFloor;
  const activeLevel = Number.isFinite(a.actRms) ? a.actRms : a.kwRms;
  const snrDb = noiseReliable ? round1(activeLevel - a.noiseFloor) : 99;
  const effectiveNoiseFloor = noiseReliable ? Math.max(a.noiseFloor, projectedNoiseFloor) : a.noiseFloor;

  const rumble = monoSafe && a.bands.rumble > THRESHOLDS.rumbleVoiceRatio;
  const muddy = monoSafe && a.bands.lowMid > THRESHOLDS.lowMidVoiceRatio;
  const dull = monoSafe && a.bands.presence < THRESHOLDS.presenceVoiceMinRatio;
  const hiss = monoSafe && a.bands.hiss > THRESHOLDS.hissRatio;
  const sibilance = monoSafe && a.bands.sibilance > THRESHOLDS.sibilanceRatio;

  const denoiseByRaw = a.noiseFloor > THRESHOLDS.noiseBaseDbfs;
  const denoiseByBoost = projectedNoiseFloor > THRESHOLDS.projectedNoiseWarnDbfs;
  const denoiseBySnr = snrDb < THRESHOLDS.voiceSnrWarnDb;
  const denoiseTriggered = monoSafe && noiseReliable && (denoiseByRaw || denoiseByBoost || denoiseBySnr);

  const rawAmt = denoiseTriggered
    ? Math.round(((effectiveNoiseFloor - THRESHOLDS.noiseBaseDbfs) / 30) * 80)
    : 0;
  const snrAmt = denoiseTriggered && denoiseBySnr
    ? Math.round((THRESHOLDS.voiceSnrWarnDb - snrDb) * 1.5 + 10)
    : 0;
  const denoiseAmt = denoiseTriggered
    ? clamp(Math.max(8, rawAmt, snrAmt), PR_V26_LIMITS.denoise.amountMinPct, SAFE_MODE_CAPS.denoiseMaxPct)
    : 0;

  const needsComp = peakToLoudness(a) > THRESHOLDS.plrThresholdDb
    || (monoSafe && a.lra > THRESHOLDS.lraVoiceThresholdDb)
    || Math.abs(delta) >= 1.5
    || a.kwRms > platform.targetLufs;

  // Air-shelf three-stage safety gate
  const airC1 = monoSafe && (!noiseReliable ? true : (effectiveNoiseFloor <= THRESHOLDS.noiseBaseDbfs && snrDb > THRESHOLDS.snrAirMinDb && !denoiseTriggered));
  const airC2 = monoSafe && (a.sfm8k ?? 1) <= THRESHOLDS.sfmAirMax;
  const airC3 = monoSafe && a.bands.sibilance <= THRESHOLDS.sibilanceRatio && (a.pSib ?? 0) <= THRESHOLDS.pSibAirThresholdDbfs;
  const airShelf = monoSafe && noiseReliable && airC1 && airC2 && airC3;

  let airBlock = '';
  if (!monoSafe) airBlock = '負相關反相風險高，保持關閉以免誤傷人聲';
  else if (!noiseReliable) airBlock = '缺少純靜音停頓，保持關閉防高頻底噪放大';
  else if (!airC1) airBlock = '高頻底噪或增益後底噪已偏高，保持關閉以免雜訊變明顯';
  else if (!airC2) airBlock = '8kHz 以上偏白噪，保持關閉以免放大嘶聲';
  else if (!airC3) airBlock = '齒音能量已偏重，保持關閉以免咬字更刺耳';

  return {
    audiogain: Math.abs(round1(delta)) >= 0.5,
    denoise: denoiseTriggered,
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
    estTotalBoostDb,
    projectedNoiseFloor,
    snrDb,
    effectiveNoiseFloor,
    denoiseByRaw,
    denoiseByBoost,
    denoiseBySnr,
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
  const hp = monoSafe && a.bands.rumble > THRESHOLDS.rumbleBgmRatio;
  return {
    fader: true,
    hp,
    maskLowMid: mudSer,
    maskMid: midSer,
    maskeq: maskEq,
    bgmeq: hp || maskEq,
    bgmdyn: monoSafe && a.lra > THRESHOLDS.lraBgmThresholdDb,
    crossTrack: cross
  };
}

// ===== Structured Track 1 (Voice) PR Audio Track Mixer Builder =====
export function buildVoiceChain(a, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const outFmt = settings.outFmt || 'wav';
  const tgt = platform.targetLufs;
  const effTp = getEffectiveTp(platform, outFmt);

  const agLim = PR_V26_LIMITS.audioGain;
  const dnLim = PR_V26_LIMITS.denoise;
  const deLim = PR_V26_LIMITS.deesser;
  const dynLim = PR_V26_LIMITS.dynamics;
  const eqLim = PR_V26_LIMITS.parametricEq;
  const limLim = PR_V26_LIMITS.hardLimiter;

  const gainSplit = computeVoiceGainSplit(a, tgt, effTp);
  const cgDefault = gainSplit.clipGainDb;
  const gainCapped = gainSplit.gainCapped;
  const prioritizedAudioGain = gainSplit.prioritizedAudioGain;
  const residual = gainSplit.makeUpDb;

  const flags = voiceFlags(a, settings);
  if (residual > 0.1) {
    flags.needsComp = true;
    flags.dynamics = true;
  }
  const cgEnabled = Math.abs(cgDefault) >= 0.5 || gainCapped || prioritizedAudioGain;
  flags.audiogain = cgEnabled;
  const clipGainDb = cgEnabled ? cgDefault : 0;
  const phaseLimited = !monoDerivedReliable(a);

  // 前置 · Audio Gain
  const audioGainFx = {
    id: 'audiogain',
    slot: '前置',
    slotTitle: '前置 · Audio Gain（電平前置）',
    name: 'Audio Gain（右鍵 Clip 設定）',
    recommended: cgEnabled,
    enabled: cgEnabled,
    status: cgEnabled ? '建議套用' : '已略過',
    confidence: '中高',
    why: !cgEnabled
      ? `實測人聲 ${a.kwRms.toFixed(1)} LUFS 已貼近目標 ${tgt} LUFS，略過前置增益直接進效果槽`
      : prioritizedAudioGain
      ? `實測僅 ${a.kwRms.toFixed(1)} LUFS（距目標 +${gainSplit.rawDelta.toFixed(1)} dB），優先由 Audio Gain 補齊 +${cgDefault.toFixed(1)} dB，避免把過大增益塞進壓縮與限幅`
      : gainCapped
      ? `實測 ${a.kwRms.toFixed(1)} LUFS 距目標差 ${gainSplit.rawDelta >= 0 ? '+' : ''}${gainSplit.rawDelta} dB，受限峰值先推 ${cgDefault >= 0 ? '+' : ''}${cgDefault.toFixed(1)} dB 避免削波`
      : `實測 ${a.kwRms.toFixed(1)} LUFS 與目標 ${tgt} LUFS 差 ${cgDefault >= 0 ? '+' : ''}${cgDefault.toFixed(1)} dB，先對齊基礎電平`,
    skipReason: cgEnabled
      ? ''
      : `人聲響度與目標 ${tgt} LUFS 相差不到 0.5 dB，略過 Audio Gain 減少多餘調整`,
    params: cgEnabled ? [
      param(
        'Adjust Gain by',
        `${cgDefault >= 0 ? '+' : ''}${cgDefault.toFixed(1)} dB`,
        prioritizedAudioGain
          ? `優先由前置補齊主要響度缺口（PR 上限 ${agLim.maxDb} dB）`
          : gainCapped
          ? '已先預留峰值安全餘裕，剩餘交由壓縮補足'
          : '依實測與目標響度差值，一次對齊基礎電平'
      ),
      param('Normalize All Peaks', '不使用', '以平均響度控制音量，避免單點瞬態壓低人聲'),
      ...(residual > 0.1 ? [
        param('剩餘增益移轉', `+${residual.toFixed(1)} dB → Slot 3 MakeUp`, '超出上限或餘裕之推力改由壓縮補償補足')
      ] : [])
    ] : [],
    steps: cgEnabled ? [
      '於時間軸全選該軌人聲 Clip → 右鍵「Audio Gain」（快捷鍵 G）',
      `選擇「Adjust Gain by」並輸入 ${cgDefault >= 0 ? '+' : ''}${cgDefault.toFixed(1)} dB`,
      residual > 0.1 ? `剩餘 +${residual.toFixed(1)} dB 將於 Slot 3 Dynamics MakeUp 補齊` : '設定後勿再套用 Essential Sound Auto-Match'
    ] : []
  };

  // Slot 1 · DeNoise (PR v26 5 focus icon buttons + Safe Mode <= 40% cap)
  const dnFocus = (flags.rumble && flags.hiss)
    ? DENOISE_FOCUS_BUTTONS.both
    : flags.rumble
    ? DENOISE_FOCUS_BUTTONS.lower
    : flags.hiss
    ? DENOISE_FOCUS_BUTTONS.higher
    : (!flags.rumble && !flags.hiss && a.bands.mid > 0.45 && a.bands.rumble < 0.03 && a.bands.hiss < 0.02)
    ? DENOISE_FOCUS_BUTTONS.mid
    : DENOISE_FOCUS_BUTTONS.all;
  const dnMaxPct = Math.min(SAFE_MODE_CAPS.denoiseMaxPct, dnLim.amountMaxPct);
  const dnAmt = flags.denoise
    ? clamp(Math.round(flags.denoiseAmt), dnLim.amountMinPct, dnMaxPct)
    : 0;
  const dnCompGain = clamp(Math.round(dnAmt * 0.04), dnLim.gainMinDb, dnLim.gainMaxDb);
  const dnSevereNoise = flags.denoise && flags.noiseReliable && flags.effectiveNoiseFloor > SAFE_MODE_CAPS.severeNoiseFloorDbfs;
  const dnWarning = dnSevereNoise
    ? (!flags.denoiseByRaw && flags.denoiseByBoost
        ? `套用增益 +${flags.estTotalBoostDb.toFixed(1)} dB 後預估底噪達 ${flags.projectedNoiseFloor.toFixed(1)} dBFS，傳統 DeNoise 採保守上限（≤ 40%）僅能有限改善，避免傷及人聲自然度；不保證完全消除`
        : '此素材底噪過高，傳統 DeNoise 採保守上限（≤ 40%）僅能有限改善，避免傷及人聲自然度；不保證完全消除')
    : '';
  const dnSkipReason = phaseLimited
    ? '左右聲道負相關低信心，略過 DeNoise 避免抵消人聲'
    : !flags.noiseReliable
    ? '缺少純靜音停頓段，略過 DeNoise 避免誤傷語音字尾'
    : `原始底噪 ${a.noiseFloor.toFixed(1)} dBFS（增益後預估 ${flags.projectedNoiseFloor.toFixed(1)} dBFS / SNR ${flags.snrDb.toFixed(1)} dB）皆在安全範圍，略過 DeNoise 避免傷及氣音`;

  const dnWhy = !flags.denoise
    ? dnSkipReason
    : flags.denoiseByBoost && flags.estTotalBoostDb > 0
    ? `原始底噪約 ${a.noiseFloor.toFixed(1)} dBFS，套用增益 +${flags.estTotalBoostDb.toFixed(1)} dB 後將放大至約 ${flags.projectedNoiseFloor.toFixed(1)} dBFS，需於 Slot 1 先降噪（保守設定 ${dnAmt}%）`
    : !flags.denoiseByRaw && flags.denoiseBySnr
    ? `實測訊噪比僅 ${flags.snrDb.toFixed(1)} dB（低於 ${THRESHOLDS.voiceSnrWarnDb} dB），底噪相對於語音明顯，需於 Slot 1 先降噪（保守設定 ${dnAmt}%）`
    : `偵測到停頓段底噪達 ${a.noiseFloor.toFixed(1)} dBFS（高於 ${THRESHOLDS.noiseBaseDbfs} dBFS），需以 DeNoise ${dnAmt}% 保守清理空間雜訊`;

  const denoiseFx = {
    id: 'denoise',
    slot: 'Slot 1',
    slotTitle: 'Slot 1 · DeNoise',
    name: 'DeNoise（背景降噪）',
    recommended: flags.denoise,
    enabled: flags.denoise,
    status: flags.denoise ? '建議套用' : '已略過',
    confidence: flags.noiseReliable && !phaseLimited ? '中' : '低',
    why: dnWhy,
    warning: dnWarning,
    skipReason: flags.denoise ? '' : dnSkipReason,
    params: flags.denoise ? [
      param('Processing Focus', dnFocus, '依底噪頻譜集中位置點選 PR 介面對應圖示按鈕'),
      param(
        'Amount',
        `${dnAmt}%`,
        flags.denoiseByBoost
          ? '依增益後預估底噪推算並採安全上限（≤ 40%），避免出金屬機械音'
          : '依底噪與 SNR 推算並採安全上限（≤ 40%），避免出金屬機械音'
      ),
      param('Output Noise Only', 'False', '僅供試聽濾除雜訊使用，正式輸出務必關閉'),
      param('Gain', `+${dnCompGain} dB`, '補償適度降噪後造成的輕微人聲響度衰減')
    ] : [],
    steps: flags.denoise ? [
      '開啟 Audio Track Mixer → Track 1 Slot 1 掛載 Noise Reduction / Restoration → DeNoise',
      `Processing Focus 點選「${dnFocus}」，Amount 設為 ${dnAmt}%，Gain 設為 +${dnCompGain} dB`,
      '確認 Output Noise Only 為 False（未勾選）'
    ] : []
  };

  // Slot 2 · DeEsser (PR v26 defaults to Multiband)
  const deMode = 'Multiband';
  const deThrDefault = clamp(Math.round((a.kwRms + clipGainDb) - 6), deLim.thresholdMinDb, deLim.thresholdMaxDb);
  const deFreqHz = clamp(Math.round(a.bands.pkSibilance || 6300), deLim.freqMinHz, deLim.freqMaxHz);
  const deBwHz = clamp(2000, deLim.bandwidthMinHz, deLim.bandwidthMaxHz);
  const deSkipReason = phaseLimited
    ? '左右聲道負相關低信心，略過 DeEsser 避免誤判頻譜'
    : `5–8kHz 齒音佔比 ${(a.bands.sibilance * 100).toFixed(1)}% 未超標，略過 DeEsser 保留咬字清亮`;

  const deesserFx = {
    id: 'deesser',
    slot: 'Slot 2',
    slotTitle: 'Slot 2 · DeEsser',
    name: 'DeEsser（齒音抑制）',
    recommended: flags.deesser,
    enabled: flags.deesser,
    status: flags.deesser ? '建議套用' : '已略過',
    confidence: phaseLimited ? '低' : '中',
    why: flags.deesser
      ? `偵測到 5–8kHz 齒音佔比 ${(a.bands.sibilance * 100).toFixed(1)}%（峰值 ${deFreqHz} Hz），需以 DeEsser 抑制刺耳摩擦音`
      : deSkipReason,
    skipReason: flags.deesser ? '' : deSkipReason,
    params: flags.deesser ? [
      param('Mode', deMode, '僅針對齒音頻段壓縮，較 Broadband 自然不悶'),
      param('Threshold', `${deThrDefault} dB`, '已隨前置 Audio Gain 連動調整並限於 PR 範圍內'),
      param('Center Frequency', `${deFreqHz} Hz`, '對齊 STFT 實測到能量最高的齒音峰值頻率'),
      param('Bandwidth', `${deBwHz} Hz`, '涵蓋中文常見摩擦音與氣齒音主要頻寬範圍'),
      param('Output Sibilance Only', 'False', '僅供試聽抓出之齒音，正式混音務必保持關閉')
    ] : [],
    steps: flags.deesser ? [
      'Audio Track Mixer → Track 1 Slot 2 掛載 Amplitude and Compression → DeEsser',
      `Mode 選 ${deMode}，Center Frequency 設 ${deFreqHz} Hz、Bandwidth ${deBwHz} Hz`,
      `Threshold 設為 ${deThrDefault} dB，並確認 Output Sibilance Only 為 False`
    ] : []
  };

  // Slot 4 · Parametric Equalizer pre-computation (needed to compensate EQ cut loss in Slot 3 Dynamics MakeUp)
  const rumbleExcess = Math.max(0, a.bands.rumble - THRESHOLDS.rumbleVoiceRatio);
  const hpFreqDefault = flags.rumble
    ? clamp(Math.round(clamp((a.bands.pkRumble || 60) + 15 + rumbleExcess * 150, 60, 110) / 5) * 5, eqLim.freqMinHz, eqLim.freqMaxHz)
    : 0;
  const hpSlopeDb = pickHpSlope(24);

  const mudExcess = Math.max(0, a.bands.lowMid - THRESHOLDS.lowMidVoiceRatio);
  const mudConc = bandConcentration(a.specRatio, 200, 450);
  const mudMinDb = Math.max(SAFE_MODE_CAPS.voiceEqMudCutMaxDb, eqLim.gainMinDb);
  const mudGainDefault = flags.muddy
    ? round1(clamp(-(1.5 + mudExcess * 18), mudMinDb, eqLim.gainMaxDb))
    : 0;
  const mudQDefault = round1(clamp(1.1 + mudConc * 0.9, Math.max(1.1, eqLim.qMin), Math.min(2.0, eqLim.qMax)));
  const mudFreqHz = clamp(Math.round(a.bands.pkMuddy || 315), eqLim.freqMinHz, eqLim.freqMaxHz);

  const presDeficit = Math.max(0, THRESHOLDS.presenceVoiceMinRatio - a.bands.presence);
  const presConc = bandConcentration(a.specRatio, 2000, 5000);
  const presSibCap = Math.min(a.bands.sibilance > 0.045 ? 2.2 : SAFE_MODE_CAPS.voiceEqPresenceBoostMaxDb, eqLim.gainMaxDb);
  const presGainDefault = flags.dull
    ? round1(clamp(1.2 + (presDeficit / THRESHOLDS.presenceVoiceMinRatio) * 1.8, 1.2, presSibCap))
    : 0;
  const presQDefault = round1(clamp(0.9 + presConc * 0.4, Math.max(0.9, eqLim.qMin), Math.min(1.3, eqLim.qMax)));
  const presFreqHz = clamp(Math.round(a.bands.pkPresence || 2500), eqLim.freqMinHz, eqLim.freqMaxHz);

  const airMax = getAirGainMax(outFmt);
  const airPurity = clamp((THRESHOLDS.sfmAirMax - (a.sfm8k ?? THRESHOLDS.sfmAirMax)) / THRESHOLDS.sfmAirMax, 0, 1);
  const airFreqHz = clamp(12000, eqLim.freqMinHz, eqLim.freqMaxHz);
  const airGainDefault = flags.airShelf
    ? round1(clamp(0.6 + airPurity * (airMax - 0.6), 0.6, Math.min(airMax, eqLim.gainMaxDb)))
    : 0;
  const eqMasterGainDb = round1(clamp(0, eqLim.masterGainMinDb, eqLim.masterGainMaxDb));

  const eqProblems = [];
  if (hpFreqDefault >= 30) eqProblems.push(`20–80Hz 隆隆聲需 HP ${hpFreqDefault}Hz`);
  if (Math.abs(mudGainDefault) >= 0.2) eqProblems.push(`${mudFreqHz}Hz 濁厚需修 ${mudGainDefault.toFixed(1)}dB`);
  if (Math.abs(presGainDefault) >= 0.2) eqProblems.push(`${presFreqHz}Hz 較悶需補 +${presGainDefault.toFixed(1)}dB`);
  if (Math.abs(airGainDefault) >= 0.2) eqProblems.push(`高頻純淨可補 +${airGainDefault.toFixed(1)}dB`);

  const eqEnabled = !phaseLimited && eqProblems.length > 0;
  const eqSkipReason = phaseLimited
    ? '左右聲道負相關低信心，略過 Parametric EQ 避免錯調頻譜'
    : '實測各頻段能量比例均衡且無需低切，略過 Parametric EQ 保留原音色';

  // Slot 3 · Dynamics (Strict PR v26 UI order & hard limits + compression/EQ loudness loss compensation)
  const plrVal = peakToLoudness(a);
  const plrExcess = Math.max(0, plrVal - THRESHOLDS.plrThresholdDb);
  const lraExcess = phaseLimited ? 0 : Math.max(0, a.lra - THRESHOLDS.lraVoiceThresholdDb);
  const effLra = phaseLimited ? 12 : a.lra;
  const effSilent = phaseLimited ? 0.2 : clamp(a.silentRatio ?? 0.2, 0, 0.6);

  const thrDefault = round1(clamp((a.kwRms + clipGainDb) + 1.0, dynLim.thresholdMinDb, dynLim.thresholdMaxDb));
  const ratioSafeMax = Math.min(SAFE_MODE_CAPS.voiceDynamicsRatioMax, dynLim.ratioMax);
  const ratioDefault = round1(clamp(1.8 + plrExcess * 0.14 + lraExcess * 0.06, dynLim.ratioMin, ratioSafeMax));
  const attackMsDefault = round1(clamp(10 - Math.max(0, plrVal - 12) * 0.35, 3, dynLim.attackMaxMs));
  const releaseMsDefault = Math.round(clamp(105 + effLra * 2.6 + effSilent * 90, Math.max(100, dynLim.releaseMinMs), Math.min(280, dynLim.releaseMaxMs)));

  const voiceEqNegativeCutSum = eqEnabled
    ? [mudGainDefault, presGainDefault, airGainDefault]
        .filter(g => g <= -0.2)
        .reduce((sum, g) => sum + Math.abs(g), 0)
    : 0;
  const voiceHpEnabled = eqEnabled && hpFreqDefault >= 30;
  const dynGrCompDb = flags.dynamics ? round1(clamp((1 - 1 / ratioDefault) * 5.0, 0, 3.5)) : 0;
  const eqCutCompDb = flags.dynamics ? round1(clamp(voiceEqNegativeCutSum * 0.25 + (voiceHpEnabled ? 0.4 : 0), 0, 1.5)) : 0;
  const effectCompDb = flags.dynamics ? round1(dynGrCompDb + eqCutCompDb) : 0;
  const baseMakeUpDb = Math.max(0, round1(gainSplit.rawDelta - clipGainDb));
  const rawMakeUpNeeded = flags.dynamics ? round1(baseMakeUpDb + effectCompDb) : round1(residual);
  const mkDefault = round1(clamp(rawMakeUpNeeded, dynLim.makeUpMinDb, dynLim.makeUpMaxDb));
  const makeUpOverflowDb = flags.dynamics && rawMakeUpNeeded > dynLim.makeUpMaxDb
    ? round1(rawMakeUpNeeded - dynLim.makeUpMaxDb)
    : 0;

  const allowAutoGate = !phaseLimited && flags.noiseReliable && a.noiseFloor > THRESHOLDS.autoGateNoiseFloorDbfs;
  const gateThr = clamp(Math.round(a.noiseFloor + 6), dynLim.thresholdMinDb, dynLim.thresholdMaxDb);
  const dynSkipReason = `實測 PLR ${plrVal.toFixed(1)} dB 與句間起伏皆在舒適範圍，略過 Dynamics 保留自然表情`;
  const mkNote = makeUpOverflowDb > 0
    ? `已達 PR MakeUp 上限 +24.0 dB（含壓縮與 EQ 損耗補償 +${effectCompDb.toFixed(1)} dB），剩餘缺口交由 Slot 5 Input Boost 保守補足`
    : effectCompDb > 0
    ? (baseMakeUpDb > 0.05
        ? `補足前置受限 +${baseMakeUpDb.toFixed(1)} dB，並含壓縮與 EQ 損耗補償 +${effectCompDb.toFixed(1)} dB`
        : `含壓縮與 EQ 損耗補償 +${effectCompDb.toFixed(1)} dB，避免壓縮與濾波使人聲偏低`)
    : (mkDefault > 0 ? '補足前置受限之增益，並嚴格限於 0–24 dB 內' : '前置增益已對齊且無壓縮損耗，此處維持零補增益');

  const dynamicsFx = {
    id: 'dynamics',
    slot: 'Slot 3',
    slotTitle: 'Slot 3 · Dynamics',
    name: 'Dynamics（勾選 Compressor 穩定動態）',
    recommended: flags.dynamics,
    enabled: flags.dynamics,
    status: flags.dynamics ? '建議套用' : '已略過',
    confidence: '中',
    why: flags.dynamics
      ? `偵測到人聲動態落差（PLR ${plrVal.toFixed(1)} dB / LRA ${phaseLimited ? '停用' : `${a.lra.toFixed(1)} dB`}），需勾選 Compressor 拉平句間音量並以 MakeUp 補償損耗`
      : dynSkipReason,
    skipReason: flags.dynamics ? '' : dynSkipReason,
    params: flags.dynamics ? [
      param('Compressor', '勾選啟用（On）', '務必勾選 Compressor 區塊才能啟動動態壓縮'),
      param('Threshold', `${thrDefault.toFixed(1)} dB`, '依前置增益後電平 +1.0 dB 推算，避免峰值偵測過度壓扁 LRA'),
      param('Ratio', `${ratioDefault.toFixed(1)}:1`, '依 PLR 與 LRA 推算並採安全上限（≤ 4.0:1），避免壓出抽吸感'),
      param('Attack', `${attackMsDefault.toFixed(1)} ms`, '對齊 PR 上限 10 ms 內映射，收斂突波不傷字頭'),
      param('Release', `${releaseMsDefault} ms`, '依停頓密度與動態推算，避免句尾出現抽吸感'),
      param('MakeUp', `+${mkDefault.toFixed(1)} dB`, mkNote),
      param(
        'AutoGate',
        allowAutoGate ? `勾選啟用（Threshold ${gateThr} dB）` : '不勾選（Off）',
        allowAutoGate ? '停頓底噪偏高，於語句空檔自動收斂環境雜音' : '底噪可控或無明顯停頓，維持關閉避免誤切字尾'
      )
    ] : [],
    steps: flags.dynamics ? [
      'Audio Track Mixer → Track 1 Slot 3 掛載 Amplitude and Compression → Dynamics',
      `確認只勾選「Compressor」（${allowAutoGate ? '並勾選 AutoGate' : 'AutoGate 保持不勾選'}）`,
      `依序輸入 Threshold ${thrDefault.toFixed(1)} dB / Ratio ${ratioDefault.toFixed(1)} / Attack ${attackMsDefault.toFixed(1)} ms / Release ${releaseMsDefault} ms / MakeUp +${mkDefault.toFixed(1)} dB`
    ] : []
  };

  // Slot 4 · Parametric Equalizer (PR v26 Gain left master, valid HP slopes, Safe Mode EQ bounds)
  const eqParams = [];
  if (eqEnabled) {
    if (hpFreqDefault >= 30) {
      eqParams.push(param(
        'HP（High-Pass）',
        `開啟 · ${hpFreqDefault} Hz（-${hpSlopeDb} dB/Oct）`,
        '20–80Hz 低頻過多，濾除風切震動並保留人聲基頻'
      ));
    }
    if (Math.abs(mudGainDefault) >= 0.2) {
      eqParams.push(param(
        'Band 2',
        `Frequency ${mudFreqHz} Hz / Gain ${mudGainDefault.toFixed(1)} dB / Q ${mudQDefault.toFixed(1)}`,
        '200–400Hz 濁厚超標，依集中度設 Q 並採 ≤ 4.0 dB 保守削減避免單薄'
      ));
    }
    if (Math.abs(presGainDefault) >= 0.2) {
      eqParams.push(param(
        'Band 4',
        `Frequency ${presFreqHz} Hz / Gain +${presGainDefault.toFixed(1)} dB / Q ${presQDefault.toFixed(1)}`,
        a.bands.sibilance > 0.045
          ? '2–5kHz 臨場偏弱但齒音略高，保守補亮 ≤ +2.2 dB 避免刺耳'
          : '2–5kHz 臨場偏弱，依頻寬集中度採 ≤ +3.0 dB 保守提亮清晰度'
      ));
    }
    if (Math.abs(airGainDefault) >= 0.2) {
      eqParams.push(param(
        'H（High Shelf）',
        `Frequency ${airFreqHz} Hz / Gain +${airGainDefault.toFixed(1)} dB`,
        outFmt === 'lossy'
          ? '通過高頻純度檢查並為有損壓縮收斂推升上限至 +1.0 dB'
          : '通過三重高頻安全檢查，採 ≤ +1.2 dB 保守提升空氣感'
      ));
    } else if (flags.airBlock) {
      eqParams.push(param(
        'H（High Shelf）',
        '保持關閉（0.0 dB）',
        flags.airBlock
      ));
    }
    eqParams.push(param('Gain（左側總增益）', `${eqMasterGainDb.toFixed(1)} dB`, '維持整體電平不變，避免影響 Slot 5 限幅門檻'));
  }

  const eqFx = {
    id: 'eq',
    slot: 'Slot 4',
    slotTitle: 'Slot 4 · Parametric Equalizer',
    name: 'Parametric Equalizer（頻譜塑形）',
    recommended: eqEnabled,
    enabled: eqEnabled,
    status: eqEnabled ? '建議套用' : '已略過',
    confidence: phaseLimited ? '低' : '中',
    why: eqEnabled
      ? `偵測到 ${eqProblems.join('、')}，需以等化器整理人聲清晰度與低頻乾淨度`
      : eqSkipReason,
    skipReason: eqEnabled ? '' : eqSkipReason,
    params: eqParams,
    steps: eqEnabled ? [
      'Audio Track Mixer → Track 1 Slot 4 掛載 Filter and EQ → Parametric Equalizer',
      '依上表點亮對應的 HP / Band / H 節點並填入 Frequency、Gain 與 Q（H 僅設頻率與增益）',
      `確認左側 Gain（左側總增益）維持 ${eqMasterGainDb.toFixed(1)} dB`
    ] : []
  };

  // Slot 5 · Hard Limiter (PR v26 bounds + 0.3 dB inter-sample safety margin + MakeUp overflow Input Boost <= 4.0 dB)
  const limMarginDb = THRESHOLDS.limiterInterSampleMarginDb ?? 0.3;
  const limMaxAmpDb = round1(clamp(effTp - limMarginDb, limLim.maxAmpMinDb, limLim.maxAmpMaxDb));
  const limInputBoostRaw = makeUpOverflowDb > 0 ? Math.min(makeUpOverflowDb, 4.0) : 0;
  const limInputBoostDb = round1(clamp(limInputBoostRaw, limLim.inputBoostMinDb, limLim.inputBoostMaxDb));
  const limLookAheadMs = clamp(7, limLim.lookAheadMinMs, limLim.lookAheadMaxMs);
  const limReleaseMs = clamp(100, limLim.releaseMinMs, limLim.releaseMaxMs);

  const limiterFx = {
    id: 'limiter',
    slot: 'Slot 5',
    slotTitle: 'Slot 5 · Hard Limiter',
    name: 'Hard Limiter（峰值上限保護）',
    recommended: true,
    enabled: true,
    status: '建議套用',
    confidence: '中高',
    why: `為確保輸出符合 ${platform.label} 峰值上限 ${effTp.toFixed(1)} dBTP，最後一槽固定掛載 Hard Limiter 並預留 ${limMarginDb.toFixed(1)} dB 避免 PR 限幅器漏掉樣本間峰值`,
    skipReason: '',
    params: [
      param(
        'Maximum Amplitude',
        `${limMaxAmpDb.toFixed(1)} dB`,
        `依目標 ${effTp.toFixed(1)} dBTP 再預留 ${limMarginDb.toFixed(1)} dB 避免 PR 限幅器漏掉樣本間峰值`
      ),
      param(
        'Input Boost',
        limInputBoostDb > 0 ? `+${limInputBoostDb.toFixed(1)} dB` : `${limInputBoostDb.toFixed(1)} dB`,
        limInputBoostDb > 0
          ? `Slot 3 MakeUp 已頂 24.0 dB 上限，由此處保守補足剩餘 +${limInputBoostDb.toFixed(1)} dB（上限 4.0 dB）`
          : '電平已由前置與壓縮補足，此處不額外重複推高'
      ),
      param('Look-Ahead Time', `${limLookAheadMs} ms`, '提前 7ms 預讀瞬態波峰，減少硬削波產生之失真'),
      param('Release Time', `${limReleaseMs} ms`, '平緩恢復限幅增益，避免人聲出現明顯抽吸感'),
      param('Link Channels', a.ch > 1 ? 'True' : 'False', a.ch > 1 ? '立體聲雙軌連動限幅，維持左右聲像平衡不斷裂' : '單聲道素材無需跨聲道連動，保持 False 即可')
    ],
    steps: [
      'Audio Track Mixer → Track 1 Slot 5 掛載 Amplitude and Compression → Hard Limiter',
      `將 Maximum Amplitude 鎖定為 ${limMaxAmpDb.toFixed(1)} dB（已含 ${limMarginDb.toFixed(1)} dB 樣本間緩衝），Input Boost 設為 ${limInputBoostDb > 0 ? `+${limInputBoostDb.toFixed(1)}` : limInputBoostDb.toFixed(1)} dB`,
      `Look-Ahead Time 設 ${limLookAheadMs} ms、Release Time 設 ${limReleaseMs} ms、Link Channels 設 ${a.ch > 1 ? 'True' : 'False'}`
    ]
  };

  return {
    flags: {
      audiogain: audioGainFx.enabled,
      denoise: denoiseFx.enabled,
      deesser: deesserFx.enabled,
      dynamics: dynamicsFx.enabled,
      eq: eqFx.enabled,
      limiter: limiterFx.enabled
    },
    effects: [audioGainFx, denoiseFx, deesserFx, dynamicsFx, eqFx, limiterFx],
    effectiveSettings: {
      clipGainDb,
      gainCapped,
      prioritizedAudioGain,
      residualGainDb: mkDefault,
      denoise: {
        enabled: denoiseFx.enabled,
        amountPct: dnAmt,
        gainDb: dnCompGain,
        focus: dnFocus,
        projectedNoiseFloor: flags.projectedNoiseFloor,
        snrDb: flags.snrDb,
        effectiveNoiseFloor: flags.effectiveNoiseFloor,
        estTotalBoostDb: flags.estTotalBoostDb
      },
      deesser: { enabled: deesserFx.enabled, mode: deMode, freqHz: deFreqHz, bandwidthHz: deBwHz, thresholdDb: deThrDefault },
      dynamics: {
        enabled: dynamicsFx.enabled,
        thresholdDb: thrDefault,
        ratio: ratioDefault,
        attackMs: attackMsDefault,
        releaseMs: releaseMsDefault,
        makeUpDb: mkDefault,
        baseMakeUpDb,
        dynGrCompDb,
        eqCutCompDb,
        effectCompDb,
        makeUpOverflowDb
      },
      eq: {
        enabled: eqFx.enabled,
        hpFreqHz: hpFreqDefault,
        hpSlopeDb,
        mudFreqHz,
        mudGainDb: mudGainDefault,
        mudQ: mudQDefault,
        presFreqHz,
        presGainDb: presGainDefault,
        presQ: presQDefault,
        airFreqHz,
        airGainDb: airGainDefault,
        masterGainDb: eqMasterGainDb
      },
      limiter: {
        enabled: true,
        ceilingDbtp: limMaxAmpDb,
        targetTpDbtp: effTp,
        marginDb: limMarginDb,
        inputBoostDb: limInputBoostDb,
        lookAheadMs: limLookAheadMs,
        releaseMs: limReleaseMs
      },
      targetLufs: tgt
    }
  };
}

// ===== Structured Track 2 (BGM) PR Audio Track Mixer Builder =====
export function buildBgmChain(a, settings = {}, voiceAnalysis = null) {
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const dm = DUCK_MATRIX[settings.duckType] || DUCK_MATRIX.vlog;
  const effTp = getEffectiveTp(platform, settings.outFmt || 'wav');
  const fl = bgmFlags(a, voiceAnalysis);
  const phaseLimited = !monoDerivedReliable(a);
  const cross = fl.crossTrack;
  const hasVoiceBaseline = Boolean(voiceAnalysis);

  const agLim = PR_V26_LIMITS.audioGain;
  const faderLim = PR_V26_LIMITS.trackFader;
  const eqLim = PR_V26_LIMITS.parametricEq;
  const dynLim = PR_V26_LIMITS.dynamics;

  const voiceRefLufs = platform.targetLufs;
  const attMid = Math.round((dm.attMin + dm.attMax) / 2);
  const targetBedLufs = round1(voiceRefLufs + attMid);

  // Slot 1 · Parametric Equalizer (HP + Masking EQ)
  const bgmRumbleExcess = Math.max(0, a.bands.rumble - THRESHOLDS.rumbleBgmRatio);
  const hpFreqHz = fl.hp
    ? clamp(Math.round(clamp((a.bands.pkRumble || 50) + bgmRumbleExcess * 140, 40, 100) / 5) * 5, eqLim.freqMinHz, eqLim.freqMaxHz)
    : 0;
  const hpSlopeDb = pickHpSlope(12);

  const lowMidFreq = clamp(Math.round(cross?.lowMidPeakFc || 350), eqLim.freqMinHz, eqLim.freqMaxHz);
  const vocalFreq = clamp(Math.round(cross?.vocalCorePeakFc || 1600), eqLim.freqMinHz, eqLim.freqMaxHz);
  const lowMidQ = cross
    ? round1(clamp(1.0 + cross.lowMidConcentration * 0.8, Math.max(1.0, eqLim.qMin), Math.min(1.8, eqLim.qMax)))
    : round1(clamp(1.0 + bandConcentration(a.specRatio, 200, 450) * 0.6, Math.max(1.0, eqLim.qMin), Math.min(1.6, eqLim.qMax)));
  const vocalQ = cross
    ? round1(clamp(1.0 + cross.vocalCoreConcentration * 0.8, Math.max(1.0, eqLim.qMin), Math.min(1.8, eqLim.qMax)))
    : round1(clamp(1.0 + bandConcentration(a.specRatio, 800, 4000) * 0.6, Math.max(1.0, eqLim.qMin), Math.min(1.6, eqLim.qMax)));

  const lowMidCutDb = fl.maskLowMid
    ? (cross
        ? round1(clamp(-(1.5 + Math.max(0, cross.lowMidScore - 0.11) * 18), Math.max(-5.5, eqLim.gainMinDb), eqLim.gainMaxDb))
        : round1(clamp(-(1.5 + Math.max(0, a.bands.lowMid - THRESHOLDS.bgmLowMidMaskRatio) * 15), Math.max(-4.5, eqLim.gainMinDb), eqLim.gainMaxDb)))
    : 0;
  const vocalCutDb = fl.maskMid
    ? (cross
        ? round1(clamp(-(1.5 + Math.max(0, cross.vocalCoreScore - THRESHOLDS.crossTrackOverlapRatio) * 16), Math.max(-6.0, eqLim.gainMinDb), eqLim.gainMaxDb))
        : round1(clamp(-(1.5 + Math.max(0, a.bands.mid - THRESHOLDS.bgmMidMaskRatio) * 14), Math.max(-4.5, eqLim.gainMinDb), eqLim.gainMaxDb)))
    : (fl.maskeq && !fl.maskLowMid
        ? round1(clamp(-(1.5 + Math.max(0, a.bands.vocalOverlap - THRESHOLDS.bgmMaskHeuristicRatio) * 12), Math.max(-4.5, eqLim.gainMinDb), eqLim.gainMaxDb))
        : 0);
  const bgmEqMasterGainDb = round1(clamp(0, eqLim.masterGainMinDb, eqLim.masterGainMaxDb));

  const bgmEqParts = [];
  if (hpFreqHz >= 30) bgmEqParts.push(`HP ${hpFreqHz}Hz`);
  if (Math.abs(lowMidCutDb) >= 0.2) bgmEqParts.push(`${lowMidFreq}Hz ${lowMidCutDb.toFixed(1)}dB`);
  if (Math.abs(vocalCutDb) >= 0.2) bgmEqParts.push(`${vocalFreq}Hz ${vocalCutDb.toFixed(1)}dB`);

  const bgmEqEnabled = !phaseLimited && bgmEqParts.length > 0;
  const bgmEqSkipReason = phaseLimited
    ? '左右聲道負相關低信心，略過 BGM EQ 避免加劇相位抵消'
    : 'BGM 低頻未堆積且語音頻帶未見明顯遮蔽衝突，略過避讓 EQ';

  const bgmEqParams = [];
  if (bgmEqEnabled) {
    if (hpFreqHz >= 30) {
      bgmEqParams.push(param(
        'HP（High-Pass）',
        `開啟 · ${hpFreqHz} Hz（-${hpSlopeDb} dB/Oct）`,
        '20–80Hz 次低頻偏重，平緩低切避免與人聲混濁'
      ));
    }
    if (Math.abs(lowMidCutDb) >= 0.2) {
      bgmEqParams.push(param(
        'Band 2',
        `Frequency ${lowMidFreq} Hz / Gain ${lowMidCutDb.toFixed(1)} dB / Q ${lowMidQ.toFixed(1)}`,
        cross
          ? '雙軌 200–450Hz 能量重疊明顯，挖空以免蓋住人聲厚度'
          : '單軌估算 200–400Hz 能量偏高，保守微修讓出空間'
      ));
    }
    if (Math.abs(vocalCutDb) >= 0.2) {
      bgmEqParams.push(param(
        'Band 3',
        `Frequency ${vocalFreq} Hz / Gain ${vocalCutDb.toFixed(1)} dB / Q ${vocalQ.toFixed(1)}`,
        cross
          ? '雙軌人聲核心頻段衝突明顯，依重疊集中度設 Q 避讓'
          : '單軌估算語音頻帶偏滿，保守修讓出對白清晰區'
      ));
    }
    bgmEqParams.push(param('Gain（左側總增益）', `${bgmEqMasterGainDb.toFixed(1)} dB`, '整體音量由 Track Fader 統一控制，不在此處重複加減'));
  }

  const bgmEqFx = {
    id: 'bgmeq',
    slot: 'Slot 1',
    slotTitle: 'Slot 1 · Parametric Equalizer',
    name: cross ? 'Parametric Equalizer（雙軌頻譜避讓）' : 'Parametric Equalizer（單軌避讓推測）',
    recommended: bgmEqEnabled,
    enabled: bgmEqEnabled,
    status: bgmEqEnabled ? '建議套用' : '已略過',
    confidence: phaseLimited ? '低' : (cross ? '中高' : '低'),
    why: bgmEqEnabled
      ? (cross
          ? `已與步驟 1 人聲實測頻譜交叉比對，偵測到頻段衝突需避讓（${bgmEqParts.join(' · ')}）`
          : `僅依 BGM 頻譜分布推算低頻／語音帶避讓（${bgmEqParts.join(' · ')}）`)
      : bgmEqSkipReason,
    skipReason: bgmEqEnabled ? '' : bgmEqSkipReason,
    params: bgmEqParams,
    steps: bgmEqEnabled ? [
      'Audio Track Mixer → Track 2 Slot 1 掛載 Parametric Equalizer',
      `依序開啟並輸入 ${bgmEqParts.join('、')}`,
      `左側 Gain（左側總增益）保持 ${bgmEqMasterGainDb.toFixed(1)} dB，音壓比例交由 Track Fader 控制`
    ] : []
  };

  // Slot 2 · Dynamics (Optional, clamped to PR v26 Dynamics limits: Attack 5–10ms, Release <= 500ms, MakeUp 0–24dB)
  const bgmLraExcess = phaseLimited ? 0 : Math.max(0, a.lra - THRESHOLDS.lraBgmThresholdDb);
  const bgmThrDefault = clamp(Math.round(a.actRms - 4), dynLim.thresholdMinDb, dynLim.thresholdMaxDb);
  const bgmRatioDefault = round1(clamp(1.8 + bgmLraExcess * 0.12, dynLim.ratioMin, Math.min(4.0, dynLim.ratioMax)));
  const bgmAtkDefault = round1(clamp(10 - bgmLraExcess * 0.25, 5, dynLim.attackMaxMs));
  const bgmRelDefault = Math.round(clamp(180 + bgmLraExcess * 5, Math.max(160, dynLim.releaseMinMs), Math.min(350, dynLim.releaseMaxMs)));
  const bgmMakeUpDb = round1(clamp(0, dynLim.makeUpMinDb, dynLim.makeUpMaxDb));
  const bgmDynEnabled = !phaseLimited && fl.bgmdyn;
  const bgmDynSkipReason = phaseLimited
    ? '左右聲道負相關低信心，略過 BGM 壓縮維持原動態'
    : `BGM 動態起伏 ${a.lra.toFixed(1)} dB 尚稱平穩，略過壓縮免過度壓扁配樂`;

  const bgmDynFx = {
    id: 'bgmdyn',
    slot: 'Slot 2',
    slotTitle: 'Slot 2 · Dynamics（選用）',
    name: 'Dynamics（穩定配樂起伏）',
    recommended: bgmDynEnabled,
    enabled: bgmDynEnabled,
    status: bgmDynEnabled ? '建議套用' : '已略過',
    confidence: phaseLimited ? '低' : '中',
    why: bgmDynEnabled
      ? `偵測到 BGM 動態落差達 ${a.lra.toFixed(1)} dB（高於 ${THRESHOLDS.lraBgmThresholdDb} dB），先溫和收斂峰值再壓低推桿才不會忽大忽小`
      : bgmDynSkipReason,
    skipReason: bgmDynEnabled ? '' : bgmDynSkipReason,
    params: bgmDynEnabled ? [
      param('Compressor', '勾選啟用（On）', '勾選壓縮器收斂配樂高潮段與安靜段之間落差'),
      param('Threshold', `${bgmThrDefault} dB`, '依實測有效 RMS 推算，只輕壓過於突出的樂段'),
      param('Ratio', `${bgmRatioDefault.toFixed(1)}:1`, '依 BGM 響度落差連續計算，維持音樂原有張力'),
      param('Attack', `${bgmAtkDefault.toFixed(1)} ms`, '於 PR 上限 10 ms 內微調，兼顧節奏起音與收斂'),
      param('Release', `${bgmRelDefault} ms`, '配合樂句自然回彈，避免底層音樂出現抽吸感'),
      param('MakeUp', `+${bgmMakeUpDb.toFixed(1)} dB`, '整體輸出音量由 Track Fader 精準控制不需補增益')
    ] : [],
    steps: bgmDynEnabled ? [
      'Audio Track Mixer → Track 2 Slot 2 掛載 Amplitude and Compression → Dynamics',
      `勾選 Compressor，設 Threshold ${bgmThrDefault} dB / Ratio ${bgmRatioDefault.toFixed(1)} / Attack ${bgmAtkDefault.toFixed(1)} ms / Release ${bgmRelDefault} ms`,
      `MakeUp 維持 +${bgmMakeUpDb.toFixed(1)} dB`
    ] : []
  };

  // Track Fader (Track 2, clamped strictly <= +15.0 dB, including EQ/Dynamics loudness-loss compensation)
  const activeBand2Cut = bgmEqEnabled && lowMidCutDb <= -0.2 ? Math.abs(lowMidCutDb) : 0;
  const activeBand3Cut = bgmEqEnabled && vocalCutDb <= -0.2 ? Math.abs(vocalCutDb) : 0;
  const bgmHpEnabled = bgmEqEnabled && hpFreqHz >= 30;
  const bgmEqCompDb = bgmEqEnabled
    ? round1(clamp((activeBand2Cut + activeBand3Cut) * 0.42 + (bgmHpEnabled ? 0.5 : 0), 0, 5.0))
    : 0;
  const bgmDynCompDb = bgmDynEnabled
    ? round1(clamp((1 - 1 / bgmRatioDefault) * 3.5, 0, 2.5))
    : 0;
  const bgmEffectCompDb = round1(bgmEqCompDb + bgmDynCompDb);

  const rawDialogueFader = round1(targetBedLufs - a.kwRms + bgmEffectCompDb);
  const dialogueFaderDb = round1(clamp(rawDialogueFader, -60, faderLim.maxDb));
  const dialogueOverflowDb = rawDialogueFader > faderLim.maxDb
    ? round1(clamp(rawDialogueFader - faderLim.maxDb, 0, agLim.maxDb))
    : 0;

  const rawNoSpeechFader = round1(voiceRefLufs - a.kwRms + bgmEffectCompDb);
  const noSpeechFaderDb = round1(clamp(rawNoSpeechFader, -60, faderLim.maxDb));
  const noSpeechOverflowDb = rawNoSpeechFader > faderLim.maxDb
    ? round1(clamp(rawNoSpeechFader - faderLim.maxDb, 0, agLim.maxDb))
    : 0;

  const projectedBedTpDb = round1(a.tpDb + rawDialogueFader);
  const compNoteSuffix = bgmEffectCompDb > 0 ? `，已含 EQ/動態補償 +${bgmEffectCompDb.toFixed(1)} dB` : '';

  const faderFx = {
    id: 'fader',
    slot: 'Track Fader',
    slotTitle: 'Track 2 · Track Fader（BGM 主音量推桿）',
    name: 'Audio Track Mixer · Track Fader',
    recommended: true,
    enabled: true,
    status: '建議套用',
    confidence: hasVoiceBaseline ? '中高' : '中',
    why: dialogueOverflowDb > 0
      ? `BGM 實測僅 ${a.kwRms.toFixed(1)} LUFS，推桿已鎖在 PR 上限 +${faderLim.maxDb.toFixed(1)} dB${compNoteSuffix}，剩餘 +${dialogueOverflowDb.toFixed(1)} dB 請改用右鍵 Audio Gain 補足`
      : hasVoiceBaseline
      ? `已對齊步驟 1 人聲目標 ${voiceRefLufs} LUFS（人聲實測 ${voiceAnalysis.kwRms.toFixed(1)} LUFS），BGM 實測 ${a.kwRms.toFixed(1)} LUFS 需調整 Track Fader 才不會蓋過對白${compNoteSuffix}`
      : `尚未分析步驟 1 人聲，暫依目前目標 ${voiceRefLufs} LUFS 與 BGM 實測 ${a.kwRms.toFixed(1)} LUFS 預估 Track Fader 數值${compNoteSuffix}`,
    skipReason: '',
    params: [
      param(
        'Track Fader（有對白時）',
        `${dialogueFaderDb >= 0 ? '+' : ''}${dialogueFaderDb.toFixed(1)} dB`,
        dialogueOverflowDb > 0
          ? `達推桿上限 +15 dB${compNoteSuffix}，剩餘 +${dialogueOverflowDb.toFixed(1)} dB 請改用右鍵 Audio Gain 補足`
          : `將配樂壓至約 ${targetBedLufs.toFixed(1)} LUFS（低於人聲目標 ${Math.abs(attMid)} dB${compNoteSuffix}）`
      ),
      param(
        'Track Fader（無對白空檔參考）',
        `${noSpeechFaderDb >= 0 ? '+' : ''}${noSpeechFaderDb.toFixed(1)} dB`,
        noSpeechOverflowDb > 0
          ? `達推桿上限 +15 dB${compNoteSuffix}，剩餘 +${noSpeechOverflowDb.toFixed(1)} dB 請改用右鍵 Audio Gain 補足`
          : `僅片頭或純音樂橋段可手動 Keyframe 推回至 ${voiceRefLufs} LUFS${compNoteSuffix}`
      ),
      param(
        '目標人聲／配樂落差',
        `${attMid} dB（${dm.label}）`,
        '依所選影片節奏設定背景墊底音量與人聲分離度'
      ),
      param(
        '調後預估峰值',
        `${projectedBedTpDb.toFixed(1)} dBTP`,
        projectedBedTpDb <= effTp
          ? `低於目標上限 ${effTp.toFixed(1)} dBTP，不需額外掛限幅`
          : `注意仍高於 ${effTp.toFixed(1)} dBTP，可斟酌加掛限幅保護`
      )
    ],
    steps: [
      '開啟 Premiere Pro Audio Track Mixer，找到 BGM 所在軌道（如 Track 2）',
      `將 Track 2 音量推桿（Track Fader）設為 ${dialogueFaderDb >= 0 ? '+' : ''}${dialogueFaderDb.toFixed(1)} dB`,
      dialogueOverflowDb > 0
        ? `因已達 PR 推桿上限 +15.0 dB，請右鍵 BGM Clip → Audio Gain 再補足剩餘 +${dialogueOverflowDb.toFixed(1)} dB`
        : '若不改用 Essential Sound 自動閃避，無需再做額外衰減以免重複壓低'
    ]
  };

  return {
    flags: {
      fader: true,
      bgmeq: bgmEqFx.enabled,
      bgmdyn: bgmDynFx.enabled,
      hp: fl.hp && !phaseLimited,
      maskeq: fl.maskeq && !phaseLimited
    },
    hasVoiceBaseline,
    faderPlan: {
      voiceRefLufs,
      targetBedLufs,
      dialogueFaderDb,
      dialogueOverflowDb,
      noSpeechFaderDb,
      noSpeechOverflowDb,
      bgmEqCompDb,
      bgmDynCompDb,
      bgmEffectCompDb,
      projectedBedTpDb,
      attMid,
      dm
    },
    crossTrack: cross,
    effects: [faderFx, bgmEqFx, bgmDynFx],
    effectiveSettings: {
      fader: {
        dialogueFaderDb,
        dialogueOverflowDb,
        noSpeechFaderDb,
        noSpeechOverflowDb,
        bgmEqCompDb,
        bgmDynCompDb,
        bgmEffectCompDb,
        targetBedLufs,
        voiceRefLufs
      },
      bgmeq: {
        enabled: bgmEqFx.enabled,
        hpFreqHz,
        hpSlopeDb,
        lowMidFreqHz: lowMidFreq,
        lowMidCutDb,
        lowMidQ,
        vocalFreqHz: vocalFreq,
        vocalCutDb,
        vocalQ,
        masterGainDb: bgmEqMasterGainDb
      },
      bgmdyn: {
        enabled: bgmDynFx.enabled,
        thresholdDb: bgmThrDefault,
        ratio: bgmRatioDefault,
        attackMs: bgmAtkDefault,
        releaseMs: bgmRelDefault,
        makeUpDb: bgmMakeUpDb
      }
    }
  };
}

// ===== Optional Essential Sound Ducking Reference (Mutually exclusive with manual Track Fader) =====
export function buildEssentialSoundDuckPlan(va, ba, settings = {}) {
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const dm = DUCK_MATRIX[settings.duckType] || DUCK_MATRIX.vlog;
  const attMid = Math.round((dm.attMin + dm.attMax) / 2);
  const atkMid = Math.round((dm.atkMin + dm.atkMax) / 2);
  const relMid = Math.round((dm.relMin + dm.relMax) / 2);

  const voiceRefLufs = platform.targetLufs;
  const bgmBaseGainDb = round1(clamp(voiceRefLufs - ba.kwRms, PR_V26_LIMITS.audioGain.minDb, PR_V26_LIMITS.audioGain.maxDb));
  const duckAmountDb = attMid;
  const targetBgmNoSpeech = round1(voiceRefLufs);
  const duckedBgmLufs = round1(targetBgmNoSpeech + duckAmountDb);
  const cross = evaluateCrossTrackMasking(va, ba);
  const warning = '僅在改用 Essential Sound 自動閃避時參考，與 Audio Track Mixer 手動拉低 Track Fader 二選一，切勿重複套用。';

  const duckFx = {
    id: 'duck',
    slot: '選用',
    slotTitle: 'Essential Sound · Ducking（選用替代方案）',
    name: `Essential Sound · Ducking（${dm.label}）`,
    recommended: false,
    enabled: true,
    status: '選用參考',
    confidence: '中高',
    why: `若希望無對白時音樂自動回升且不手動畫關鍵影格，可改用 Essential Sound 取代 Track Fader 壓低`,
    skipReason: '',
    params: [
      param('互斥提醒', 'Track Fader 改回 0.0 dB', '與手動壓低 Track Fader 二選一，切勿重複套用衰減'),
      param('BGM Clip Gain（基準）', `${bgmBaseGainDb >= 0 ? '+' : ''}${bgmBaseGainDb.toFixed(1)} dB`, `先將原曲 ${ba.kwRms.toFixed(1)} LUFS 對齊至無對白基準 ${targetBgmNoSpeech.toFixed(1)} LUFS`),
      param('Tag Clip As / Duck Against', 'Music / Dialogue', '分別將 BGM 標記為 Music、人聲標記為 Dialogue'),
      param('Duck Amount', `${duckAmountDb} dB`, `有人聲時自動閃避至約 ${duckedBgmLufs.toFixed(1)} LUFS 避免遮蔽`),
      param('Sensitivity / Fades', `50 / ${atkMid}–${relMid} ms`, `依節奏設定反應約 ${atkMid} ms、恢復約 ${relMid} ms`)
    ],
    steps: [
      '若採用本方案，請先把 Audio Track Mixer 的 Track 2 Fader 歸回 0.0 dB',
      `將 BGM Clip Gain 先調 ${bgmBaseGainDb >= 0 ? '+' : ''}${bgmBaseGainDb.toFixed(1)} dB 對齊無對白基準 ${targetBgmNoSpeech.toFixed(1)} LUFS`,
      `在 Essential Sound 勾選 Ducking（Duck Against Dialogue），設 Duck Amount ${duckAmountDb} dB、Fades ${relMid} ms`
    ]
  };

  return {
    warning,
    voiceRefLufs,
    rawBgmLufs: round1(ba.kwRms),
    targetBgmNoSpeech,
    duckedBgmLufs,
    bgmBaseGainDb,
    duckAmountDb,
    attackMs: atkMid,
    releaseMs: relMid,
    sensitivity: 50,
    crossTrack: cross,
    dm,
    effects: [duckFx]
  };
}

export const buildMixPlan = buildEssentialSoundDuckPlan;

// ===== Step 3: Delivery QC 3-Mode Verification, PR v26 Remediation & Before/After Reconciliation =====
const round2 = v => Math.round(v * 100) / 100;
const formatSignedDb = v => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`;

export function evaluateDeliveryQc(qcAnalysis, settings = {}, refs = null) {
  if (!qcAnalysis) return null;
  let voiceAnalysis = null;
  let bgmAnalysis = null;
  if (refs && typeof refs === 'object') {
    if ('kwRms' in refs || 'tpDb' in refs) {
      voiceAnalysis = refs;
    } else {
      voiceAnalysis = refs.voice || null;
      bgmAnalysis = refs.bgm || null;
    }
  }

  const qcMode = QC_MODES[settings.qcMode] ? settings.qcMode : DEFAULT_QC_MODE;
  const modeCfg = QC_MODES[qcMode];
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const outFmt = settings.outFmt || 'wav';
  const dm = DUCK_MATRIX[settings.duckType] || DUCK_MATRIX.vlog;
  const attMid = Math.round((dm.attMin + dm.attMax) / 2);
  const programTargetLufs = platform.targetLufs;
  const bgmDuckOffsetDb = qcMode === 'bgm' ? attMid : null;
  const targetLufs = qcMode === 'bgm' ? round1(programTargetLufs + attMid) : programTargetLufs;
  const targetTp = getEffectiveTp(platform, outFmt);

  // Light 1: True Peak ceiling (reserve 0.3 dB inter-sample margin on Hard Limiter guidance)
  const limMarginDb = THRESHOLDS.limiterInterSampleMarginDb ?? 0.3;
  const limLim = PR_V26_LIMITS.hardLimiter;
  const recLimAmp = round1(clamp(targetTp - limMarginDb, limLim.maxAmpMinDb, limLim.maxAmpMaxDb));
  const tpOver = round2((qcAnalysis.tpDb ?? -96) - targetTp);
  const isMinorPeakOver = tpOver > 0 && tpOver <= 0.5;
  const extraStepDownDb = isMinorPeakOver ? round1(Math.max(0.3, tpOver + 0.2)) : 0;
  const steppedLimAmp = isMinorPeakOver
    ? round1(clamp(recLimAmp - extraStepDownDb, limLim.maxAmpMinDb, limLim.maxAmpMaxDb))
    : recLimAmp;
  let peakLight;
  if (tpOver <= 0) {
    peakLight = {
      id: 'peak',
      title: '峰值防線（True Peak）',
      level: 'pass',
      badge: 'PASS',
      valueText: `${qcAnalysis.tpDb.toFixed(1)} dBTP`,
      detail: `符合目標上限 ${targetTp.toFixed(1)} dBTP（餘裕 ${Math.abs(tpOver).toFixed(1)} dB），無跨樣本爆音風險。`
    };
  } else if (isMinorPeakOver) {
    peakLight = {
      id: 'peak',
      title: '峰值防線（True Peak）',
      level: 'warn',
      badge: '警戒',
      valueText: `${qcAnalysis.tpDb.toFixed(1)} dBTP`,
      detail: qcMode === 'mix'
        ? `微幅超出上限 +${tpOver.toFixed(2)} dB（目標 ${targetTp.toFixed(1)} dBTP）。若未掛載，請於 Master 總軌掛載 Hard Limiter（Maximum Amplitude ${recLimAmp.toFixed(1)} dB，已預留 ${limMarginDb.toFixed(1)} dB 樣本間緩衝）；若該軌已設過 ${recLimAmp.toFixed(1)} dB 仍微幅超標，請從目前 Maximum Amplitude 再往下拉低 ${extraStepDownDb.toFixed(1)} dB（例如改為 ${steppedLimAmp.toFixed(1)} dB），不要重複填入相同數值。`
        : `微幅超出上限 +${tpOver.toFixed(2)} dB（目標 ${targetTp.toFixed(1)} dBTP）。請確認已設 Hard Limiter（${recLimAmp.toFixed(1)} dB）；若該軌已設過 ${recLimAmp.toFixed(1)} dB 仍微幅超標，請從目前 Maximum Amplitude 再往下拉低 ${extraStepDownDb.toFixed(1)} dB（例如改為 ${steppedLimAmp.toFixed(1)} dB），不要重複填入相同數值。`
    };
  } else {
    const cutDb = round1(tpOver + limMarginDb);
    peakLight = {
      id: 'peak',
      title: '峰值防線（True Peak）',
      level: 'fail',
      badge: 'FAIL',
      valueText: `${qcAnalysis.tpDb.toFixed(1)} dBTP`,
      detail: qcMode === 'mix'
        ? `超出上限 +${tpOver.toFixed(2)} dB（目標 ${targetTp.toFixed(1)} dBTP），請於 Master 總軌最後一槽掛載 Hard Limiter（Maximum Amplitude ${recLimAmp.toFixed(1)} dB，預留 ${limMarginDb.toFixed(1)} dB 樣本間緩衝）壓住總輸出峰值。`
        : `超出上限 +${tpOver.toFixed(2)} dB（目標 ${targetTp.toFixed(1)} dBTP），建議將 Hard Limiter Maximum Amplitude 設為 ${recLimAmp.toFixed(1)} dB（降至少 ${cutDb.toFixed(1)} dB），並確認其位於最後一槽。`
    };
  }

  // Light 2: Integrated LUFS target alignment (mode-specific tolerances & BGM duck target)
  const lufsDiff = round2((qcAnalysis.kwRms ?? -70) - targetLufs);
  const absDiff = Math.abs(lufsDiff);
  const signedDiffStr = `${lufsDiff >= 0 ? '+' : ''}${lufsDiff.toFixed(1)} dB`;
  const targetLabelFull = qcMode === 'bgm'
    ? `有對白墊底目標 ${targetLufs.toFixed(1)} LUFS（${programTargetLufs} ${attMid} dB，${dm.label}）`
    : `${platform.label} 目標 ${targetLufs.toFixed(1)} LUFS`;

  let loudnessLight;
  if (absDiff <= modeCfg.lufsPassTol) {
    loudnessLight = {
      id: 'loudness',
      title: qcMode === 'bgm' ? '墊底響度（有對白目標 LUFS）' : '整體響度（Integrated LUFS）',
      level: 'pass',
      badge: 'PASS',
      valueText: `${qcAnalysis.kwRms.toFixed(1)} LUFS`,
      detail: `符合${targetLabelFull}（誤差 ${signedDiffStr}，落於 ±${modeCfg.lufsPassTol.toFixed(1)} LU 容許區間內）。`
    };
  } else if (absDiff <= modeCfg.lufsWarnTol) {
    const dirWord = lufsDiff > 0 ? '偏大' : '偏小';
    const fixHint = lufsDiff > 0 ? `需降低約 ${absDiff.toFixed(1)} dB` : `需補足約 ${absDiff.toFixed(1)} dB`;
    loudnessLight = {
      id: 'loudness',
      title: qcMode === 'bgm' ? '墊底響度（有對白目標 LUFS）' : '整體響度（Integrated LUFS）',
      level: 'warn',
      badge: dirWord,
      valueText: `${qcAnalysis.kwRms.toFixed(1)} LUFS`,
      detail: qcMode === 'bgm'
        ? `距離${targetLabelFull} ${dirWord} ${absDiff.toFixed(1)} dB（誤差 ${signedDiffStr}），請微調 Track 2 Fader（${fixHint}）。`
        : `距離目標 ${targetLufs.toFixed(1)} LUFS ${dirWord} ${absDiff.toFixed(1)} dB（誤差 ${signedDiffStr}），建議調整前置增益（${fixHint}）。`
    };
  } else {
    const dirWord = lufsDiff > 0 ? '高於目標' : '低於目標';
    loudnessLight = {
      id: 'loudness',
      title: qcMode === 'bgm' ? '墊底響度（有對白目標 LUFS）' : '整體響度（Integrated LUFS）',
      level: 'fail',
      badge: 'FAIL',
      valueText: `${qcAnalysis.kwRms.toFixed(1)} LUFS`,
      detail: qcMode === 'bgm'
        ? `與${targetLabelFull}落差達 ${absDiff.toFixed(1)} dB（${dirWord}，誤差 ${signedDiffStr}），請依下方 Track 2 Fader 建議調整避免壓過人聲或完全消失。`
        : `與目標 ${targetLufs.toFixed(1)} LUFS 落差達 ${absDiff.toFixed(1)} dB（${dirWord}，誤差 ${signedDiffStr}），請依下方 PR 補救建議調整。`
    };
  }

  // Light 3: Dynamics & Clarity (LRA spread / over-compression check)
  const lraVal = qcAnalysis.lra ?? 0;
  const durVal = qcAnalysis.dur ?? 0;
  let dynamicsLight;
  if (lraVal > 15) {
    dynamicsLight = {
      id: 'dynamics',
      title: '動態與清晰度狀態',
      level: 'warn',
      badge: '起伏偏寬',
      valueText: `${lraVal.toFixed(1)} LU`,
      detail: qcMode === 'bgm'
        ? `BGM 成品 LRA 達 ${lraVal.toFixed(1)} LU（> 15 LU），樂段高低潮落差偏大，建議開啟 Track 2 Slot 2 Dynamics 收斂起伏。`
        : `成品 LRA 達 ${lraVal.toFixed(1)} LU（> 15 LU），句間或段落大小聲仍偏寬，建議剪開偏小聲段落單獨補 Clip Gain。`
    };
  } else if (durVal >= 3.1 && lraVal < 3 && qcAnalysis.tpDb >= targetTp - 1.0) {
    dynamicsLight = {
      id: 'dynamics',
      title: '動態與清晰度狀態',
      level: 'warn',
      badge: '過度壓扁',
      valueText: `${lraVal.toFixed(1)} LU`,
      detail: `成品 LRA 僅 ${lraVal.toFixed(1)} LU（< 3 LU）且峰值緊貼天花板 ${targetTp.toFixed(1)} dBTP，可能有壓縮吃重感；請從目前設定相對放寬 Ratio（-0.5:1）與 Threshold（+3.0 dB）。若原本語氣就平穩且 3 秒試聽聽感自然，黃燈可直接交片，不必反覆重調。`
    };
  } else {
    dynamicsLight = {
      id: 'dynamics',
      title: '動態與清晰度狀態',
      level: 'pass',
      badge: 'PASS',
      valueText: `${lraVal.toFixed(1)} LU`,
      detail: durVal < 3.1
        ? `素材短於 3.1 秒（LRA ${lraVal.toFixed(1)} LU 僅供參考），動態與峰值無明顯過度壓扁風險。`
        : `成品 LRA ${lraVal.toFixed(1)} LU 落於自然清晰區間（3–15 LU），未見明顯抽吸或過度壓扁。`
    };
  }

  const lights = [peakLight, loudnessLight, dynamicsLight];
  let overall;
  if (lights.some(l => l.level === 'fail')) {
    overall = { level: 'fail', label: '紅燈 FAIL · 建議修正後再交片' };
  } else if (lights.some(l => l.level === 'warn')) {
    overall = { level: 'warn', label: '黃燈警戒 · 建議微調後交付' };
  } else {
    overall = { level: 'pass', label: '綠燈 PASS · 符合交片規範' };
  }

  // PR v26 real-time remediation suggestions (all clamped strictly within PR_V26_LIMITS)
  const remediationItems = [];
  if (peakLight.level !== 'pass') {
    const limAmp = recLimAmp;
    const limBoost = round1(clamp(0, limLim.inputBoostMinDb, limLim.inputBoostMaxDb));
    const limLook = clamp(7, limLim.lookAheadMinMs, limLim.lookAheadMaxMs);
    const limRel = clamp(100, limLim.releaseMinMs, limLim.releaseMaxMs);
    const linkVal = (qcAnalysis.ch ?? 2) > 1 ? 'True' : 'False';
    const peakParams = [
      param('Maximum Amplitude', `${limAmp.toFixed(1)} dB`, `依目標 ${targetTp.toFixed(1)} dBTP 預留 ${limMarginDb.toFixed(1)} dB 避免 PR 限幅器漏掉樣本間峰值，消除 +${tpOver.toFixed(2)} dB 超標風險`),
      ...(isMinorPeakOver ? [
        param(
          `若已設過 ${limAmp.toFixed(1)} dB（相對下調）`,
          `再往下拉低 -${extraStepDownDb.toFixed(1)} dB（例如 ${steppedLimAmp.toFixed(1)} dB）`,
          '勿重複填入相同數值；直接從目前 Maximum Amplitude 刻度往下退讓'
        )
      ] : []),
      param('Input Boost', `${limBoost.toFixed(1)} dB`, '僅做峰值削波防護，維持 0.0 dB 不再推升總量'),
      param('Look-Ahead Time', `${limLook} ms`, '符合 PR v26 5–20 ms 區間，預讀瞬態波峰減低失真'),
      param('Release Time', `${limRel} ms`, '符合 PR v26 40–200 ms 區間，避免總軌限幅抽吸'),
      param('Link Channels', linkVal, linkVal === 'True' ? '立體聲雙軌連動限幅，維持左右平衡' : '單聲道維持 False')
    ];
    const peakTip = isMinorPeakOver
      ? `若該軌已設過 ${limAmp.toFixed(1)} dB 仍微幅超標，請從目前 Maximum Amplitude 再往下拉低 ${extraStepDownDb.toFixed(1)} dB（例如改為 ${steppedLimAmp.toFixed(1)} dB），不要重複填入相同數值。`
      : '';
    remediationItems.push({
      id: 'remedy-peak',
      severity: peakLight.level,
      target: 'PR Master 總軌（Mix Track）',
      effectName: 'Master 總軌 · Hard Limiter（立即壓住超標峰值）',
      why: `實測 True Peak ${qcAnalysis.tpDb.toFixed(1)} dBTP 超出目標上限 +${tpOver.toFixed(2)} dB（上限 ${targetTp.toFixed(1)} dBTP），請在 Master 總軌最後一槽掛載 Hard Limiter，並預留 ${limMarginDb.toFixed(1)} dB 避免 PR 限幅器漏掉樣本間峰值。`,
      tip: peakTip,
      params: peakParams,
      numericValues: {
        ceilingDbtp: limAmp,
        targetTpDbtp: targetTp,
        marginDb: limMarginDb,
        ...(isMinorPeakOver ? { extraStepDownDb, steppedCeilingDbtp: steppedLimAmp } : {}),
        inputBoostDb: limBoost,
        lookAheadMs: limLook,
        releaseMs: limRel,
        tpOverDb: tpOver
      }
    });
  }

  if (loudnessLight.level !== 'pass') {
    const agLim = PR_V26_LIMITS.audioGain;
    const faderLim = PR_V26_LIMITS.trackFader;
    const dynLim = PR_V26_LIMITS.dynamics;
    const rawAdjDb = round1(-lufsDiff);

    if (qcMode === 'voice') {
      const adjDb = round1(clamp(rawAdjDb, agLim.minDb, agLim.maxDb));
      const makeUpAltDb = rawAdjDb > 0 ? round1(clamp(rawAdjDb, dynLim.makeUpMinDb, dynLim.makeUpMaxDb)) : 0;
      const clampedNote = adjDb !== rawAdjDb ? `（已夾限於 PR 上下限 ±96.0 dB）` : '';
      remediationItems.push({
        id: 'remedy-loudness',
        severity: loudnessLight.level,
        target: 'Track 1（人聲軌）',
        effectName: `Track 1 · Audio Gain 補救微調（${formatSignedDb(adjDb)}）`,
        why: `單獨人聲實測 ${qcAnalysis.kwRms.toFixed(1)} LUFS，需調整 ${formatSignedDb(adjDb)} 以對齊 ${targetLufs.toFixed(1)} LUFS${clampedNote}。`,
        params: [
          param('Track 1 Audio Gain (Adjust Gain by)', formatSignedDb(adjDb), `直接在人聲 Clip 上${adjDb >= 0 ? '再補' : '再降'} ${Math.abs(adjDb).toFixed(1)} dB`),
          param(
            'Slot 3 Dynamics MakeUp（擇一替代）',
            rawAdjDb > 0 ? formatSignedDb(makeUpAltDb) : '維持 0.0 dB（不可為負）',
            rawAdjDb > dynLim.makeUpMaxDb
              ? 'MakeUp 上限僅 +24.0 dB，大缺口建議由前置 Audio Gain 補足'
              : rawAdjDb > 0
              ? '若不想改 Clip Gain，可在 Compressor MakeUp 加同等數值（需掛 Slot 5 Limiter）'
              : 'PR MakeUp 下限為 0 dB，要降音量請直接調低 Audio Gain'
          )
        ],
        numericValues: {
          audioGainDeltaDb: adjDb,
          makeUpAltDb
        }
      });
    } else if (qcMode === 'bgm') {
      const faderAdjDb = round1(clamp(rawAdjDb, -60, faderLim.maxDb));
      const overflowAudioGainDb = rawAdjDb > faderLim.maxDb
        ? round1(clamp(rawAdjDb - faderLim.maxDb, 0, agLim.maxDb))
        : 0;
      const bgmParams = [
        param(
          'Track 2 Track Fader（相對目前推桿位置）',
          formatSignedDb(faderAdjDb),
          overflowAudioGainDb > 0
            ? `已達 PR Track Fader 上限 +15.0 dB，剩餘 +${overflowAudioGainDb.toFixed(1)} dB 請改用右鍵 Audio Gain 補足`
            : `於目前 Track 2 Fader 刻度再${faderAdjDb >= 0 ? '推高' : '拉低'} ${Math.abs(faderAdjDb).toFixed(1)} dB`
        )
      ];
      if (overflowAudioGainDb > 0) {
        bgmParams.push(
          param(
            'Track 2 Clip 右鍵 Audio Gain（補足餘額）',
            `+${overflowAudioGainDb.toFixed(1)} dB`,
            '因 Track Fader 最大僅支援 +15.0 dB，剩餘增益改從 Clip Audio Gain 補齊'
          )
        );
      }
      remediationItems.push({
        id: 'remedy-loudness',
        severity: loudnessLight.level,
        target: 'Track 2（BGM 軌）',
        effectName: `Track 2 · Track Fader 補救微調（${formatSignedDb(faderAdjDb)}）`,
        why: `單獨 BGM 實測 ${qcAnalysis.kwRms.toFixed(1)} LUFS，對齊有對白墊底目標 ${targetLufs.toFixed(1)} LUFS 需調整 ${formatSignedDb(rawAdjDb)}。`,
        params: bgmParams,
        numericValues: {
          trackFaderDeltaDb: faderAdjDb,
          audioGainOverflowDb: overflowAudioGainDb
        }
      });
    } else {
      const trackDeltaDb = round1(clamp(rawAdjDb, -60, faderLim.maxDb));
      const overflowAudioGainDb = rawAdjDb > faderLim.maxDb
        ? round1(clamp(rawAdjDb - faderLim.maxDb, 0, agLim.maxDb))
        : 0;
      const voiceSoloDeltaDb = round1(clamp(rawAdjDb, agLim.minDb, agLim.maxDb));
      const mixParams = [
        param(
          'Track 1 ＋ Track 2 等量微調',
          formatSignedDb(trackDeltaDb),
          overflowAudioGainDb > 0
            ? `推桿上限為 +15.0 dB，兩軌推桿滿額後剩餘 +${overflowAudioGainDb.toFixed(1)} dB 請改用右鍵 Audio Gain 補足`
            : `兩軌同時調整 ${formatSignedDb(trackDeltaDb)}，可維持原本人聲與配樂比例`
        ),
        param(
          '或僅調整 Track 1（Audio Gain）',
          formatSignedDb(voiceSoloDeltaDb),
          '若僅需校正人聲主體音量，直接增減 Track 1 前置 Audio Gain 即可'
        )
      ];
      remediationItems.push({
        id: 'remedy-loudness',
        severity: loudnessLight.level,
        target: 'Track 1 / Track 2 混音平衡',
        effectName: `最終混音整體補救微調（${formatSignedDb(trackDeltaDb)}）`,
        why: `混音實測 ${qcAnalysis.kwRms.toFixed(1)} LUFS 與目標 ${targetLufs.toFixed(1)} LUFS 落差 ${signedDiffStr}，需對成品微調 ${formatSignedDb(rawAdjDb)}。`,
        params: mixParams,
        numericValues: {
          trackDeltaDb,
          audioGainOverflowDb: overflowAudioGainDb,
          voiceSoloDeltaDb
        }
      });
    }
  }

  if (dynamicsLight.level !== 'pass') {
    const dynLim = PR_V26_LIMITS.dynamics;
    if (lraVal > 15) {
      if (qcMode === 'bgm') {
        const bgmRatio = round1(clamp(2.5, dynLim.ratioMin, dynLim.ratioMax));
        const bgmAtk = round1(clamp(8.0, 3, dynLim.attackMaxMs));
        const bgmRel = clamp(220, dynLim.releaseMinMs, dynLim.releaseMaxMs);
        const bgmMk = round1(clamp(0, dynLim.makeUpMinDb, dynLim.makeUpMaxDb));
        remediationItems.push({
          id: 'remedy-dynamics',
          severity: 'warn',
          target: 'Track 2（BGM Slot 2）',
          effectName: 'Track 2 Slot 2 · 啟用 Dynamics 收斂 BGM 起伏',
          why: `BGM 成品 LRA 達 ${lraVal.toFixed(1)} LU（> 15 LU），配樂高低潮落差過大容易時隱時現。`,
          params: [
            param('Compressor / Ratio', `${bgmRatio.toFixed(1)}:1`, '溫和收斂配樂高潮突波，避免吵到人聲'),
            param('Attack / Release', `${bgmAtk.toFixed(1)} ms / ${bgmRel} ms`, '貼合 PR v26 上限並保持樂句流暢'),
            param('MakeUp', `+${bgmMk.toFixed(1)} dB`, '維持 0 dB，整體音量由 Track Fader 控制')
          ],
          numericValues: {
            bgmRatio,
            bgmAttackMs: bgmAtk,
            bgmReleaseMs: bgmRel,
            bgmMakeUpDb: bgmMk
          }
        });
      } else {
        remediationItems.push({
          id: 'remedy-dynamics',
          severity: 'warn',
          target: '時間軸人聲 Clip',
          effectName: '時間軸 Clip Gain 分段拉齊後再重新匯出',
          why: `成品 LRA 達 ${lraVal.toFixed(1)} LU（> 15 LU），單靠整軌壓縮易讓大聲段過壓、小聲段仍不清楚。`,
          params: [
            param('剪輯分段處理', '剪開明顯偏小／偏大段落', '在時間軸先對偏小段 Clip Gain 補 +3 至 +5 dB，再套用混音槽位')
          ],
          numericValues: {}
        });
      }
    } else {
      const ratioStepDown = 0.5;
      const minRelaxedRatio = 1.5;
      const thrShiftDb = 3.0;
      const lraTip = '若原本語氣就平穩且 3 秒試聽聽感自然，黃燈可直接交片，不必反覆重調；若要重調請採相對放寬，勿重複填入相同數值。';
      remediationItems.push({
        id: 'remedy-dynamics',
        severity: 'warn',
        target: 'Track 1 Slot 3（Dynamics）',
        effectName: '放寬 Track 1 Dynamics 壓縮強度（相對退讓，解救過度壓扁）',
        why: `成品 LRA 僅 ${lraVal.toFixed(1)} LU 且峰值緊貼天花板，人聲動態過扁易產生壓迫感；請以目前 PR 刻度相對退讓，避免重複填入相同數值。`,
        tip: lraTip,
        params: [
          param('Ratio（相對下調）', `從目前設定往下放寬 -${ratioStepDown.toFixed(1)}:1（最低 ${minRelaxedRatio.toFixed(1)}:1）`, '若目前已接近或低於 1.8:1，則改為停用 Compressor 或僅保留輕微壓縮'),
          param('Threshold（相對調高）', `從目前刻度往上調高 +${thrShiftDb.toFixed(1)} dB`, '將門檻往上再退 3 dB，只壓最尖銳的字句並恢復呼吸感'),
          param('停止條件（聽感確認）', '3 秒試聽自然即可直接交片', '若原本語氣就平穩且 3 秒試聽聽感自然，黃燈可直接交片，不必反覆重調')
        ],
        numericValues: {
          ratioStepDown,
          minRelaxedRatio,
          thresholdRaiseDb: thrShiftDb
        }
      });
    }
  }

  const remediation = remediationItems.length === 0
    ? { allPass: true, summary: '已達交片標準，無需額外補救', items: [] }
    : {
        allPass: false,
        summary: `依 ${modeCfg.shortLabel} 複檢結果產生 ${remediationItems.length} 項 PR v26 即時補救微調建議（數值均在 PR 合法範圍內）：`,
        items: remediationItems
      };

  // Mode-specific Before vs After comparison table
  const fmtDelta = (v, unit) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} ${unit}`;
  const buildCoreMetricRows = (beforeAnalysis, statusTargets) => {
    const dLufs = round1(qcAnalysis.kwRms - beforeAnalysis.kwRms);
    const dTp = round1(qcAnalysis.tpDb - beforeAnalysis.tpDb);
    const dLra = round1(qcAnalysis.lra - beforeAnalysis.lra);
    return [
      {
        id: 'lufs',
        metric: 'Integrated LUFS',
        before: `${beforeAnalysis.kwRms.toFixed(1)} LUFS`,
        after: `${qcAnalysis.kwRms.toFixed(1)} LUFS`,
        delta: fmtDelta(dLufs, 'LU'),
        status: loudnessLight.level === 'pass'
          ? `已對齊 ${statusTargets} 目標`
          : `距目標差 ${signedDiffStr}`,
        statusLevel: loudnessLight.level
      },
      {
        id: 'tp',
        metric: 'True Peak (dBTP)',
        before: `${beforeAnalysis.tpDb.toFixed(1)} dBTP`,
        after: `${qcAnalysis.tpDb.toFixed(1)} dBTP`,
        delta: fmtDelta(dTp, 'dB'),
        status: peakLight.level === 'pass'
          ? `鎖定於 ${targetTp.toFixed(1)} dBTP 內`
          : `超出 ${targetTp.toFixed(1)} dBTP`,
        statusLevel: peakLight.level
      },
      {
        id: 'lra',
        metric: 'LRA 動態範圍 (LU)',
        before: `${beforeAnalysis.lra.toFixed(1)} LU`,
        after: `${qcAnalysis.lra.toFixed(1)} LU`,
        delta: fmtDelta(dLra, 'LU'),
        status: dynamicsLight.level === 'pass'
          ? '動態受控自然'
          : dynamicsLight.badge,
        statusLevel: dynamicsLight.level
      }
    ];
  };

  let compareHeading;
  let compareMissingHint;
  let comparison = null;

  if (qcMode === 'bgm') {
    compareHeading = '改前 vs. 改後對帳（步驟 2 BGM 原曲 vs. 單獨 BGM 成品）';
    compareMissingHint = '尚未完成步驟 2 BGM 原曲分析；目前顯示單獨 BGM 紅綠燈判定，補齊步驟 2 後將自動顯示原曲 vs. 成品響度與避讓頻段對帳表。';
    if (bgmAnalysis) {
      const rows = buildCoreMetricRows(bgmAnalysis, `${targetLufs.toFixed(1)} LUFS`);
      const bOverlapPct = (bgmAnalysis.bands?.vocalOverlap || 0) * 100;
      const qOverlapPct = (qcAnalysis.bands?.vocalOverlap || 0) * 100;
      const dOverlapPct = round1(qOverlapPct - bOverlapPct);
      const bLowMidPct = (bgmAnalysis.bands?.lowMid || 0) * 100;
      const qLowMidPct = (qcAnalysis.bands?.lowMid || 0) * 100;
      const dLowMidPct = round1(qLowMidPct - bLowMidPct);
      const phaseOk = monoDerivedReliable(qcAnalysis) && monoDerivedReliable(bgmAnalysis);

      rows.push(
        {
          id: 'vocalOverlap',
          metric: '人聲重疊頻段佔比 (300Hz–3kHz)',
          before: `${bOverlapPct.toFixed(1)}%`,
          after: `${qOverlapPct.toFixed(1)}%`,
          delta: fmtDelta(dOverlapPct, '%'),
          status: !phaseOk
            ? '相位負相關僅供參考'
            : dOverlapPct <= -1.0 || qOverlapPct <= THRESHOLDS.crossTrackOverlapRatio * 100
            ? '避讓生效或重疊可控'
            : '重疊偏高，確認 Track 2 EQ 是否啟用',
          statusLevel: !phaseOk
            ? 'muted'
            : (qOverlapPct > THRESHOLDS.crossTrackOverlapRatio * 100 && dOverlapPct > -1.0) ? 'warn' : 'pass'
        },
        {
          id: 'lowMid',
          metric: '中低頻能量佔比 (200–400Hz)',
          before: `${bLowMidPct.toFixed(1)}%`,
          after: `${qLowMidPct.toFixed(1)}%`,
          delta: fmtDelta(dLowMidPct, '%'),
          status: !phaseOk
            ? '相位負相關僅供參考'
            : qLowMidPct <= THRESHOLDS.bgmLowMidMaskRatio * 100 || dLowMidPct < -0.5
            ? '中低頻不與人聲打架'
            : '中低頻偏厚，注意與男聲重疊',
          statusLevel: !phaseOk
            ? 'muted'
            : (qLowMidPct > THRESHOLDS.bgmLowMidMaskRatio * 100 && dLowMidPct >= -0.5) ? 'warn' : 'pass'
        }
      );

      const alignmentSummary = overall.level === 'pass'
        ? `對帳結果（單獨 BGM）：墊底響度已對齊 ${targetLufs.toFixed(1)} LUFS（誤差 ${signedDiffStr}）且峰值合規。`
        : `對帳結果（單獨 BGM）：${lights.filter(l => l.level !== 'pass').map(l => l.title).join('、')}尚未達標，請依上方 Track 2 補救建議調整。`;

      comparison = {
        mode: 'bgm',
        beforeLabel: '改前（步驟 2 BGM 原曲）',
        afterLabel: '改後（單獨 BGM 成品）',
        rows,
        alignmentSummary
      };
    }
  } else if (qcMode === 'mix') {
    compareHeading = '改前 vs. 改後對帳（步驟 1 原始人聲 vs. 最終混音成品）';
    compareMissingHint = '尚未完成步驟 1 原始人聲分析；目前顯示最終混音紅綠燈判定，補齊步驟 1 後將自動顯示響度／峰值／動態對帳（已自動隱藏受音樂干擾的單軌底噪列）。';
    if (voiceAnalysis) {
      const rows = buildCoreMetricRows(voiceAnalysis, `${targetLufs.toFixed(1)} LUFS`);
      const alignmentSummary = overall.level === 'pass'
        ? `對帳結果（最終混音）：已達成 ${platform.label}（${targetLufs} LUFS / ${targetTp.toFixed(1)} dBTP）；已自動隱藏會受 BGM 干擾的單軌底噪與頻譜列。`
        : `對帳結果（最終混音）：${lights.filter(l => l.level !== 'pass').map(l => l.title).join('、')}尚未達標；已自動隱藏單軌底噪列，請依上方補救建議修正。`;

      comparison = {
        mode: 'mix',
        beforeLabel: '改前（步驟 1 原音）',
        afterLabel: '改後（最終混音成品）',
        rows,
        alignmentSummary
      };
    }
  } else {
    compareHeading = '改前 vs. 改後對帳（步驟 1 原始人聲 vs. 單獨人聲成品）';
    compareMissingHint = '尚未完成步驟 1 原始人聲分析；目前顯示單獨人聲成品紅綠燈判定，補齊步驟 1 人聲後將自動顯示完整 6 項改前 vs. 改後對帳表。';
    if (voiceAnalysis) {
      const rows = buildCoreMetricRows(voiceAnalysis, `${targetLufs} LUFS`);
      const vLowMidPct = (voiceAnalysis.bands?.lowMid || 0) * 100;
      const qLowMidPct = (qcAnalysis.bands?.lowMid || 0) * 100;
      const dLowMidPct = round1(qLowMidPct - vLowMidPct);
      const vSibPct = (voiceAnalysis.bands?.sibilance || 0) * 100;
      const qSibPct = (qcAnalysis.bands?.sibilance || 0) * 100;
      const dSibPct = round1(qSibPct - vSibPct);
      const dNoise = round1(qcAnalysis.noiseFloor - voiceAnalysis.noiseFloor);
      const phaseOk = monoDerivedReliable(qcAnalysis) && monoDerivedReliable(voiceAnalysis);

      rows.push(
        {
          id: 'lowMid',
          metric: '中低頻濁厚佔比 (200–400Hz)',
          before: `${vLowMidPct.toFixed(1)}%`,
          after: `${qLowMidPct.toFixed(1)}%`,
          delta: fmtDelta(dLowMidPct, '%'),
          status: !phaseOk
            ? '相位負相關僅供參考'
            : vLowMidPct > THRESHOLDS.lowMidVoiceRatio * 100
            ? (dLowMidPct < -0.5 ? '濁厚佔比已收斂' : '可再微修 200–400Hz')
            : '維持正常區間',
          statusLevel: !phaseOk
            ? 'muted'
            : (vLowMidPct > THRESHOLDS.lowMidVoiceRatio * 100 && dLowMidPct >= -0.5) ? 'warn' : 'pass'
        },
        {
          id: 'sibilance',
          metric: '5–8kHz 齒音佔比',
          before: `${vSibPct.toFixed(1)}%`,
          after: `${qSibPct.toFixed(1)}%`,
          delta: fmtDelta(dSibPct, '%'),
          status: !phaseOk
            ? '相位負相關僅供參考'
            : qSibPct <= THRESHOLDS.sibilanceRatio * 100
            ? '落於齒音安全區間'
            : (dSibPct < -0.5 ? '齒音已較原音收斂' : '齒音仍偏高，可微降 DeEsser Threshold'),
          statusLevel: !phaseOk
            ? 'muted'
            : (qSibPct > THRESHOLDS.sibilanceRatio * 100 && dSibPct >= -0.5) ? 'warn' : 'pass'
        },
        {
          id: 'noise',
          metric: '底噪 proxy（第 10 百分位）',
          before: `${voiceAnalysis.noiseFloor.toFixed(1)} dBFS`,
          after: `${qcAnalysis.noiseFloor.toFixed(1)} dBFS`,
          delta: fmtDelta(dNoise, 'dB'),
          status: (voiceAnalysis.noiseFloorReliable === false || qcAnalysis.noiseFloorReliable === false)
            ? '缺純停頓段，僅供參考'
            : (qcAnalysis.noiseFloor <= THRESHOLDS.noiseBaseDbfs || dNoise <= 2.0 ? '底噪可控（與預測對齊）' : '底噪隨增益抬升，可複檢停頓段'),
          statusLevel: (voiceAnalysis.noiseFloorReliable === false || qcAnalysis.noiseFloorReliable === false)
            ? 'muted'
            : (qcAnalysis.noiseFloor <= THRESHOLDS.noiseBaseDbfs || dNoise <= 2.0 ? 'pass' : 'warn')
        }
      );

      const alignmentSummary = overall.level === 'pass'
        ? `對帳結果（單獨人聲）：已達成 ${platform.label}（${targetLufs} LUFS / ${targetTp.toFixed(1)} dBTP）目標，6 項指標均與步驟 1 預測對齊。`
        : overall.level === 'warn'
        ? `對帳結果（單獨人聲）：接近 ${platform.label} 目標但仍有部分指標亮黃燈（${lights.filter(l => l.level === 'warn').map(l => l.title).join('、')}），請依上方補救建議微調。`
        : `對帳結果（單獨人聲）：尚未對齊 ${platform.label} 交片門檻（${lights.filter(l => l.level === 'fail').map(l => l.title).join('、')}亮紅燈），請依上方補救建議回 PR 調整。`;

      comparison = {
        mode: 'voice',
        beforeLabel: '改前（步驟 1 原音）',
        afterLabel: '改後（單獨人聲成品）',
        rows,
        alignmentSummary
      };
    }
  }

  return {
    qcMode,
    qcModeLabel: modeCfg.label,
    qcModeShortLabel: modeCfg.shortLabel,
    targetLabel: platform.label,
    programTargetLufs,
    targetLufs,
    targetTp,
    bgmDuckOffsetDb,
    lufsPassTol: modeCfg.lufsPassTol,
    lufsWarnTol: modeCfg.lufsWarnTol,
    deltas: {
      lufsDiff,
      tpOverDb: tpOver
    },
    overall,
    lights,
    remediation,
    compareHeading,
    compareMissingHint,
    comparison
  };
}

// ===== Copy & Report Builders =====
export function formatEffectCopyText(effect, trackLabel = 'Track 1') {
  if (!effect) return '';
  const header = `[${trackLabel}] ${effect.slotTitle || effect.name}（${effect.status}）`;
  if (!effect.enabled) {
    return `${header}\n略過原因：${stripHtml(effect.skipReason || effect.why)}`;
  }
  const lines = [header, `原因：${stripHtml(effect.why)}`];
  if (effect.warning) {
    lines.push(`保守提醒：${stripHtml(effect.warning)}`);
  }
  lines.push('PR 設定參數：');
  (effect.params || []).forEach(p => {
    lines.push(`- ${p.name}: ${p.value}（${stripHtml(p.note)}）`);
  });
  if (effect.steps && effect.steps.length) {
    lines.push('操作步驟：');
    effect.steps.forEach((s, i) => lines.push(`${i + 1}. ${stripHtml(s)}`));
  }
  return lines.join('\n');
}

export function trackStatus(diags) {
  if (diags.some(d => d.lvl === 'severe')) return '有風險';
  if (diags.some(d => d.lvl === 'mid')) return '可改善';
  return '未見明顯風險';
}

export function buildTrackReport(trackId, state) {
  const label = trackId === 'voice' ? '步驟 1 · 人聲 Track 1' : '步驟 2 · BGM Track 2';
  const session = state.tracks[trackId];
  if (!session || !session.analysis) {
    return { trackId, label, ready: false, status: '尚未分析', issues: [], measurements: [], effects: [], markers: [] };
  }
  const a = session.analysis;
  const settings = state.settings;
  const otherVoice = trackId === 'bgm' ? state.tracks.voice?.analysis || null : null;
  const diags = trackId === 'voice' ? diagVoice(a, settings) : diagBgm(a, settings, otherVoice);
  const chain = trackId === 'voice'
    ? buildVoiceChain(a, settings)
    : buildBgmChain(a, settings, otherVoice);
  const effTp = getEffectiveTp(settings.platform, settings.outFmt);
  const order = trackId === 'voice' ? VOICE_CHAIN_ORDER : BGM_CHAIN_ORDER;
  const resolvedMarkers = resolveProblemMarkers(a, effTp, { includeSegmentMarkers: trackId === 'voice' });
  const segmentSpreadWarning = (trackId === 'voice' && a.speechSegmentWarning && (a.segmentSpreadLu ?? 0) >= THRESHOLDS.segmentSpreadWarnLu)
    ? `段落音量落差過大（約 ${a.segmentSpreadLu.toFixed(1)} dB），整軌套用單一 Audio Gain 容易讓大聲段過壓、小聲段仍太小；建議先在 PR 時間軸將明顯偏小／偏大段落剪開單獨調 Clip Gain，再套用軌道效果。`
    : '';

  return {
    trackId,
    label,
    ready: true,
    filename: session.filename,
    status: trackStatus(diags),
    ...(a.channelCaveat ? { channelCaveat: a.channelCaveat } : {}),
    ...(segmentSpreadWarning ? { segmentSpreadWarning } : {}),
    priority: order.map(n => `${n.slot} ${n.label}`).join(' → '),
    measurements: [
      { kind: 'Estimated', name: 'Integrated Loudness', value: `${a.kwRms.toFixed(1)} LUFS` },
      { kind: 'Estimated', name: 'Estimated True Peak', value: `${a.tpDb.toFixed(1)} dBTP` },
      { kind: 'Estimated', name: 'Loudness Range (LRA)', value: `${a.lra.toFixed(1)} LU` },
      { kind: 'Reference Target', name: 'Target Loudness', value: `${settings.platform.targetLufs} LUFS` },
      { kind: 'Reference Target', name: 'Target Peak Ceiling', value: `${effTp.toFixed(1)} dBTP` }
    ],
    issues: diags.map(d => `[${d.lvl}] ${d.title}`),
    markers: resolvedMarkers.top || [],
    effects: chain.effects,
    chain
  };
}

export function buildReportData(state) {
  const tracks = ['voice', 'bgm'].map(id => buildTrackReport(id, state));
  const ready = tracks.filter(t => t.ready);
  const allIssues = ready.flatMap(t => t.issues).filter(Boolean);
  const worst = ready.some(t => t.status === '有風險') ? '有風險'
    : ready.some(t => t.status === '可改善') ? '可改善'
    : ready.length ? '未見明顯風險' : '尚未分析';

  const platform = state.settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const effTp = getEffectiveTp(platform, state.settings.outFmt);
  const report = {
    meta: {
      title: 'Premiere Pro Audio Track Mixer 設定清單',
      appVersion: APP_VERSION,
      appUpdatedAt: APP_UPDATED_AT,
      generatedAt: new Date().toLocaleString('zh-TW'),
      platform: platform.label,
      targetLufs: `${platform.targetLufs} LUFS`,
      peakCeiling: `${effTp.toFixed(1)} dBTP`,
      outputFormat: state.settings.outFmt === 'lossy' ? '有損壓縮 MP3 / AAC（含峰值餘裕）' : '無損 PCM / WAV'
    },
    summary: {
      status: worst,
      mainIssues: allIssues.slice(0, 3),
      priority: ready.map(t => `${t.label}: ${t.priority}`).join(' / ') || '請先完成步驟 1 人聲分析'
    },
    tracks
  };

  if (state.tracks.voice?.analysis && state.tracks.bgm?.analysis) {
    const duckPlan = buildEssentialSoundDuckPlan(
      state.tracks.voice.analysis,
      state.tracks.bgm.analysis,
      state.settings
    );
    report.mix = { ready: true, plan: duckPlan, effects: duckPlan.effects };
  } else {
    report.mix = { ready: false, note: '完成步驟 1 人聲與步驟 2 BGM 分析後，才會產生選用 Essential Sound 自動閃避參數。' };
  }

  if (state.tracks.qc?.analysis) {
    report.qc = {
      ready: true,
      filename: state.tracks.qc.filename,
      result: evaluateDeliveryQc(
        state.tracks.qc.analysis,
        state.settings,
        {
          voice: state.tracks.voice?.analysis || null,
          bgm: state.tracks.bgm?.analysis || null
        }
      )
    };
  } else {
    report.qc = { ready: false };
  }
  return report;
}

export function formatReportText(state) {
  const r = buildReportData(state);
  let t = `${r.meta.title}\n工具版本：v${r.meta.appVersion} · 更新 ${r.meta.appUpdatedAt}\n產生時間：${r.meta.generatedAt}\n目標規範：${r.meta.platform}（${r.meta.targetLufs} / 峰值上限 ${r.meta.peakCeiling}）\n輸出媒介：${r.meta.outputFormat}\n${'='.repeat(52)}\n\n`;
  t += `[整體診斷摘要]\n狀態：${r.summary.status}\n主要問題：${r.summary.mainIssues.join('；') || '尚未發現明顯問題'}\nPR 處理順序：${r.summary.priority}\n\n`;

  r.tracks.forEach(track => {
    t += `[${track.label}] ${track.ready ? track.filename : '尚未上傳'}\n${'-'.repeat(42)}\n`;
    if (!track.ready) {
      t += '尚未上傳分析\n\n';
      return;
    }
    const analysis = state.tracks[track.trackId]?.analysis;
    t += `診斷狀態：${track.status}\n`;
    if (track.channelCaveat) t += `多聲道注意：${track.channelCaveat}\n`;
    if (track.segmentSpreadWarning) t += `分段調音警告：${track.segmentSpreadWarning}\n`;
    if (analysis?.stereo?.corr < 0) {
      t += '注意：左右聲道負相關，mono 衍生頻譜／降噪／齒音指標已停用。\n';
    }
    if (analysis && analysis.noiseFloorReliable === false) {
      t += `注意：${analysis.noiseFloorCaveat}\n`;
    }
    t += '量測摘要：\n';
    track.measurements.forEach(m => { t += `- ${m.kind}｜${m.name}: ${m.value}\n`; });
    if (track.markers && track.markers.length) {
      t += '關鍵問題時間點（點擊網頁波形可快速跳轉試聽）：\n';
      track.markers.forEach(m => {
        t += `- ${formatSecBrief(m.startSec)}｜${m.label}：${m.detail}\n`;
      });
    }
    t += 'PR Audio Track Mixer 設定：\n';
    track.effects.forEach(f => {
      if (!f.enabled) {
        t += `\n■ ${f.slotTitle}（已略過）\n  原因：${stripHtml(f.skipReason || f.why)}\n`;
        return;
      }
      t += `\n■ ${f.slotTitle} — ${f.name}\n`;
      t += `  原因：${stripHtml(f.why)}\n`;
      if (f.warning) t += `  保守提醒：${stripHtml(f.warning)}\n`;
      f.params.forEach(p => { t += `  - ${p.name}: ${p.value}（${stripHtml(p.note)}）\n`; });
      (f.steps || []).forEach((s, i) => { t += `  ${i + 1}. ${stripHtml(s)}\n`; });
    });
    t += '\n';
  });

  if (r.qc?.ready && r.qc.result) {
    const q = r.qc.result;
    t += `[步驟 3 · 交片紅綠燈複檢] ${r.qc.filename}\n${'-'.repeat(42)}\n`;
    t += `複檢模式：${q.qcModeLabel}（目標 ${q.targetLufs.toFixed(1)} LUFS / ${q.targetTp.toFixed(1)} dBTP）\n`;
    t += `總評：${q.overall.label}\n`;
    q.lights.forEach(l => {
      t += `- ${l.title} [${l.badge}] ${l.valueText}：${l.detail}\n`;
    });
    t += `PR 即時補救建議：${q.remediation.summary}\n`;
    q.remediation.items.forEach(item => {
      t += `■ ${item.effectName}\n  原因：${item.why}\n`;
      if (item.tip) t += `  提醒：${item.tip}\n`;
      item.params.forEach(p => { t += `  - ${p.name}: ${p.value}（${p.note}）\n`; });
    });
    if (q.comparison) {
      t += `改前 vs. 改後對帳：\n`;
      q.comparison.rows.forEach(row => {
        t += `- ${row.metric}: ${row.before} -> ${row.after}（${row.delta}｜${row.status}）\n`;
      });
    }
    t += '\n';
  }

  t += `[選用方案：Essential Sound Ducking 參考]\n${'-'.repeat(42)}\n`;
  if (!r.mix.ready) {
    t += `${r.mix.note}\n`;
  } else {
    t += `※ 提醒：${r.mix.plan.warning}\n`;
    r.mix.effects.forEach(f => {
      t += `■ ${f.name}\n`;
      f.params.forEach(p => { t += `  - ${p.name}: ${p.value}（${stripHtml(p.note)}）\n`; });
    });
  }
  t += '\n附註：本報告數值為瀏覽器端純診斷估算起點，請依實際剪輯環境與耳機聆聽作最終微調。\n';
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
  const defaultTimeline = {
    windowSec: 0.1,
    windowPeakDb: new Float32Array(0),
    sibilanceSegments: [],
    noiseSegments: [],
    segmentMarkers: []
  };
  const merged = {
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
    segmentSpreadLu: 0,
    speechSegmentWarning: false,
    speechSegments: null,
    nearPeakCount: 0,
    dcOffset: 0.001,
    silentRatio: 0.22,
    zcr: 4200,
    stereo: { corr: 0.6, width: 0.2 },
    specRatio: overrides.specRatio || Array.from({ length: T3.length }, () => 1 / T3.length),
    specEnergy: overrides.specEnergy || Array.from({ length: T3.length }, () => 1),
    pSib: -22,
    sfm8k: 0.25,
    waveform: overrides.waveform || { min, max, nearPeak, bins },
    problemTimeline: overrides.problemTimeline || defaultTimeline,
    ...overrides,
    bands: { ...defaultBands, ...(overrides.bands || {}) }
  };
  if (!overrides.markers) {
    merged.markers = resolveProblemMarkers(merged, PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY].targetTp);
  }
  return merged;
}
