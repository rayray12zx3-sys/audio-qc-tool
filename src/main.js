import {
  ANALYSIS_LIMITS,
  APP_UPDATED_AT,
  APP_VERSION,
  DEFAULT_PLATFORM_KEY,
  DEFAULT_QC_MODE,
  DUCK_MATRIX,
  PLATFORM_PRESETS,
  QC_MODES,
  clamp
} from './config.js';
import { RawInspectionPlayer } from './audio/live-engine.js';
import { resolveProblemMarkers } from './dsp/analysis-core.js';
import {
  appendCalibrationEntry,
  buildCalibrationEntry,
  clearCalibrationLog,
  computeCalibrationStats,
  deleteCalibrationEntry,
  formatCalibrationMarkdown,
  loadCalibrationLog,
  serializeCalibrationJson
} from './rules/calibration-log.js';
import {
  buildBgmChain,
  buildEssentialSoundDuckPlan,
  buildReportData,
  buildTrackReport,
  buildVoiceChain,
  diagBgm,
  diagVoice,
  evaluateDeliveryQc,
  formatEffectCopyText,
  formatReportText,
  getEffectiveTp,
  makeTestAnalysis
} from './rules/engine.js';
import {
  renderCalibrationLog,
  renderChain,
  renderDeliveryQc,
  renderDiags,
  renderEssentialSoundSection,
  renderFxList,
  renderMetrics,
  renderSpectrum,
  renderTrackSummary
} from './ui/renderers.js';
import { drawWaveform, formatTime, renderWaveformMarkers } from './ui/waveform.js';
import { AbortError, AudioWorkerManager } from './workers/worker-client.js';

// ===== Application State =====
const state = {
  activeTrack: 'voice',
  settings: {
    platform: PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY],
    outFmt: 'wav',
    duckType: 'vlog',
    qcMode: DEFAULT_QC_MODE
  },
  tracks: {
    voice: null, // { filename, size, audioBuffer, analysis }
    bgm: null,
    qc: null
  },
  runs: { voice: 0, bgm: 0, qc: 0 }
};

let audioCtx = null;
const workerManager = new AudioWorkerManager();
const player = new RawInspectionPlayer();
let copyFeedbackTimer = null;
let copyButtonIdleHtml = '';

const $ = id => document.getElementById(id);

function getAudioContext() {
  if (!audioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioCtx();
  }
  return audioCtx;
}

function syncTopbarHeightVar() {
  const bar = $('topbar');
  if (!bar) return;
  const h = Math.round(bar.getBoundingClientRect().height);
  if (h > 0) document.documentElement.style.setProperty('--topbar-h', `${h}px`);
}

// ===== Progress & Status Helpers =====
function setTrackStatus(tid, msg, isError = false) {
  const el = $('st-' + tid);
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('show', Boolean(msg));
  el.classList.toggle('is-error', Boolean(isError));
}

function setProgressBar(scope, visible, stage = '', progress = 0) {
  const box = $('prog-' + scope);
  if (!box) return;
  box.hidden = !visible;
  const label = $('prog-lbl-' + scope);
  const fill = $('prog-fill-' + scope);
  const pct = $('prog-pct-' + scope);
  const p = clamp(Math.round(progress * 100), 0, 100);
  if (label) label.textContent = stage;
  if (fill) fill.style.width = `${p}%`;
  if (pct) pct.textContent = `${p}%`;
}

function showOverlay(msg) {
  const ov = $('loadingOverlay');
  if (!ov) return;
  const msgEl = $('ldMsg');
  if (msgEl) msgEl.textContent = msg;
  ov.classList.add('show');
  ov.setAttribute('aria-busy', 'true');
}

function hideOverlay() {
  const ov = $('loadingOverlay');
  if (!ov) return;
  ov.classList.remove('show');
  ov.setAttribute('aria-busy', 'false');
}

// ===== Resolved Chains & Player Transport =====
function getResolvedChain(trackId) {
  const session = state.tracks[trackId];
  if (!session?.analysis) return null;
  if (trackId === 'voice') {
    return buildVoiceChain(session.analysis, state.settings);
  }
  return buildBgmChain(session.analysis, state.settings, state.tracks.voice?.analysis || null);
}

function syncLoopButtons() {
  document.querySelectorAll('.loop-btn').forEach(btn => {
    btn.classList.toggle('active', player.loopSegment);
    btn.setAttribute('aria-pressed', String(player.loopSegment));
    btn.textContent = player.loopSegment ? '3 秒循環：開' : '單次 3 秒';
  });
}

function updateTransportUI(scope, currentSec = 0, durationSec = 0, playing = false) {
  const playBtn = $('play-' + scope);
  const timeEl = $('time-' + scope);
  const segEl = $('seg-' + scope);
  const session = state.tracks[scope];
  const dur = durationSec || session?.analysis?.dur || 0;
  const isActiveTarget = player.target === scope;
  const seg = player.getSegment();

  if (playBtn) {
    const isPlayingHere = playing && isActiveTarget;
    playBtn.textContent = isPlayingHere ? '暫停' : '播放 3 秒原音';
    playBtn.setAttribute('aria-pressed', String(isPlayingHere));
  }
  if (timeEl) {
    const cur = isActiveTarget ? currentSec : 0;
    timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  }
  if (segEl) {
    segEl.textContent = isActiveTarget && seg.active
      ? `區段 ${formatTime(seg.startSec)}–${formatTime(seg.endSec)}`
      : '';
  }

  if (session?.analysis?.waveform) {
    const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
    const resolved = resolveProblemMarkers(session.analysis, effTp, { includeSegmentMarkers: scope === 'voice' });
    const ratio = isActiveTarget && dur > 0 ? currentSec / dur : 0;
    drawWaveform($('wf-' + scope), session.analysis.waveform, {
      trackId: scope,
      progressRatio: ratio,
      durationSec: dur,
      markers: resolved.all,
      activeSegment: isActiveTarget && seg.active ? seg : null
    });
  }
}

player.onTimeUpdate = (cur, dur, playing) => {
  if (player.target) updateTransportUI(player.target, cur, dur, playing);
};
player.onEnded = () => {
  ['voice', 'bgm', 'qc'].forEach(sc => updateTransportUI(sc, player.target === sc ? player.segmentStart : 0, 0, false));
};

// ===== Step 2 Prerequisite Guard =====
function renderBgmStepGuard() {
  const guard = $('bgmStepGuard');
  const textEl = $('bgmStepGuardText');
  const btn = $('goStep1Btn');
  if (!guard || !textEl) return;

  const voiceSession = state.tracks.voice;
  if (!voiceSession?.analysis) {
    guard.classList.add('is-warning');
    guard.classList.remove('is-locked');
    textEl.textContent = '請先完成步驟 1 人聲分析，系統才能以人聲為基準計算 BGM 參數（若先匯入 BGM 仍可防呆進行單軌估算，待補齊人聲後會自動重算）。';
    if (btn) btn.hidden = false;
  } else {
    guard.classList.remove('is-warning');
    guard.classList.add('is-locked');
    textEl.innerHTML = `已鎖定步驟 1 人聲基準（<b>${escapeSimple(voiceSession.filename)}</b> · 實測 <b>${voiceSession.analysis.kwRms.toFixed(1)} LUFS</b> → 目標 <b>${state.settings.platform.targetLufs} LUFS</b>），下方 BGM Track Fader 與避讓 EQ 將以此基準自動計算。`;
    if (btn) btn.hidden = true;
  }
}

function escapeSimple(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

// ===== Rendering =====
function renderTrack(trackId) {
  const session = state.tracks[trackId];
  const resEl = $('res-' + trackId);
  const tabEl = document.querySelector(`.tab[data-track="${trackId}"]`);
  if (!session?.analysis) {
    resEl?.classList.remove('show');
    tabEl?.classList.remove('done');
    renderChain($('chain-' + trackId), {}, trackId);
    return;
  }

  const a = session.analysis;
  const report = buildTrackReport(trackId, state);
  const chain = getResolvedChain(trackId);
  const diags = trackId === 'voice'
    ? diagVoice(a, state.settings)
    : diagBgm(a, state.settings, state.tracks.voice?.analysis || null);
  const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
  const resolvedMarkers = resolveProblemMarkers(a, effTp, { includeSegmentMarkers: trackId === 'voice' });

  renderChain($('chain-' + trackId), chain.flags, trackId);
  renderTrackSummary($('sum-' + trackId), report);
  renderMetrics($('mg-' + trackId), a, state.settings);

  const seg = player.target === trackId ? player.getSegment() : null;
  drawWaveform($('wf-' + trackId), a.waveform, {
    trackId,
    progressRatio: player.target === trackId ? player.getCurrentTime() / Math.max(a.dur, 0.01) : 0,
    durationSec: a.dur,
    markers: resolvedMarkers.all,
    activeSegment: seg && seg.active ? seg : null
  });
  renderWaveformMarkers($('wf-markers-' + trackId), resolvedMarkers.top, trackId);

  renderSpectrum($('sp-' + trackId), a.specRatio);
  renderDiags($('dl-' + trackId), diags);
  renderFxList($('fl-' + trackId), chain.effects, trackId);

  const hasAudio = Boolean(session.audioBuffer);
  const playBtn = $('play-' + trackId);
  const loopBtn = $('loop-' + trackId);
  if (playBtn) {
    playBtn.disabled = !hasAudio;
    playBtn.title = hasAudio ? '播放目前選取或預設的 3 秒原音區段' : 'Preview 模式無音訊緩衝，上傳真實音檔即可查核原音';
  }
  if (loopBtn) {
    loopBtn.disabled = !hasAudio;
  }

  const targetBadge = $('delta-' + trackId);
  if (targetBadge) {
    if (trackId === 'voice') {
      targetBadge.textContent = `${a.kwRms.toFixed(1)} → ${state.settings.platform.targetLufs} LUFS`;
    } else {
      const fp = chain.faderPlan;
      targetBadge.textContent = `對白推桿 ${fp.dialogueFaderDb >= 0 ? '+' : ''}${fp.dialogueFaderDb.toFixed(1)} dB（目標墊底 ${fp.targetBedLufs.toFixed(1)} LUFS）`;
    }
  }
  updateTransportUI(trackId, player.target === trackId ? player.getCurrentTime() : 0, a.dur, player.isPlaying);

  resEl?.classList.add('show');
  tabEl?.classList.add('done');
}

function renderMix() {
  const emptyEl = $('mixEmpty');
  const secEl = $('mixSec');
  const vs = state.tracks.voice;
  const bs = state.tracks.bgm;
  if (!vs?.analysis || !bs?.analysis) {
    if (emptyEl) emptyEl.hidden = false;
    if (secEl) secEl.hidden = true;
    return;
  }
  if (emptyEl) emptyEl.hidden = true;
  if (secEl) secEl.hidden = false;

  const duckPlan = buildEssentialSoundDuckPlan(vs.analysis, bs.analysis, state.settings);
  renderEssentialSoundSection(
    {
      mixBars: $('mixBars'),
      mixNote: $('mixNote'),
      mixFxList: $('fl-mix')
    },
    vs.analysis,
    bs.analysis,
    duckPlan
  );
}

function renderQcModeHint() {
  const hintEl = $('qcModeHint');
  if (!hintEl) return;
  const mode = QC_MODES[state.settings.qcMode] ? state.settings.qcMode : DEFAULT_QC_MODE;
  const platform = state.settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const effTp = getEffectiveTp(platform, state.settings.outFmt);
  const dm = DUCK_MATRIX[state.settings.duckType] || DUCK_MATRIX.vlog;
  const attMid = Math.round((dm.attMin + dm.attMax) / 2);

  if (mode === 'bgm') {
    const bgmTgt = (platform.targetLufs + attMid).toFixed(1);
    hintEl.textContent = `將以「有對白墊底目標」${bgmTgt} LUFS（${platform.targetLufs} ${attMid} dB，±2.0 LU）／峰值 ≤ ${effTp.toFixed(1)} dBTP 判定，不誤判為太小聲。`;
  } else if (mode === 'voice') {
    hintEl.textContent = `將以 ${platform.targetLufs} LUFS（±1.5 LU）／峰值 ≤ ${effTp.toFixed(1)} dBTP 判定，並與步驟 1 原音進行完整 6 項對帳。`;
  } else {
    hintEl.textContent = `將以最終交片紅線 ${platform.targetLufs} LUFS（±1.5 LU）／峰值 ≤ ${effTp.toFixed(1)} dBTP 判定，並自動隱藏受音樂干擾的單軌底噪列。`;
  }
}

function updateCalibrationSaveState() {
  const btn = $('calSaveBtn');
  if (!btn) return;
  btn.disabled = !(state.tracks.qc?.analysis && isCustomConfigValid());
}

function renderCalibrationSection() {
  const entries = loadCalibrationLog();
  const stats = computeCalibrationStats(entries);
  renderCalibrationLog(
    {
      statsEl: $('calStats'),
      listEl: $('calList'),
      copyMdBtn: $('calCopyMdBtn'),
      exportJsonBtn: $('calExportJsonBtn'),
      clearBtn: $('calClearBtn')
    },
    entries,
    stats
  );
}

function renderQc() {
  const session = state.tracks.qc;
  const resEl = $('res-qc');
  renderQcModeHint();
  updateCalibrationSaveState();
  if (!session?.analysis) {
    resEl?.classList.remove('show');
    return;
  }
  const a = session.analysis;
  const qcResult = evaluateDeliveryQc(a, state.settings, {
    voice: state.tracks.voice?.analysis || null,
    bgm: state.tracks.bgm?.analysis || null
  });
  renderDeliveryQc(
    {
      verdictEl: $('qcVerdict'),
      lightsEl: $('qcLights'),
      remediationEl: $('qcRemediation'),
      compareTitleEl: $('qcCompareTitle'),
      compareHintEl: $('qcCompareHint'),
      compareWrapEl: $('qcCompareWrap'),
      alignSummaryEl: $('qcAlignSummary'),
      compareTableEl: $('qcCompare')
    },
    qcResult,
    session.filename
  );

  const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
  const resolvedMarkers = resolveProblemMarkers(a, effTp, { includeSegmentMarkers: false });
  const seg = player.target === 'qc' ? player.getSegment() : null;
  drawWaveform($('wf-qc'), a.waveform, {
    trackId: 'qc',
    progressRatio: player.target === 'qc' ? player.getCurrentTime() / Math.max(a.dur, 0.01) : 0,
    durationSec: a.dur,
    markers: resolvedMarkers.all,
    activeSegment: seg && seg.active ? seg : null
  });
  renderWaveformMarkers($('wf-markers-qc'), resolvedMarkers.top, 'qc');

  const hasAudio = Boolean(session.audioBuffer);
  const playBtn = $('play-qc');
  const loopBtn = $('loop-qc');
  if (playBtn) {
    playBtn.disabled = !hasAudio;
    playBtn.title = hasAudio ? '播放目前選取或預設的 3 秒原音區段' : 'Preview 模式無音訊緩衝，上傳真實音檔即可查核成品原音';
  }
  if (loopBtn) loopBtn.disabled = !hasAudio;

  const deltaEl = $('delta-qc');
  if (deltaEl) {
    deltaEl.textContent = `${qcResult.qcModeShortLabel} · ${a.kwRms.toFixed(1)} LUFS / ${a.tpDb.toFixed(1)} dBTP（目標 ${qcResult.targetLufs.toFixed(1)} / ${qcResult.targetTp.toFixed(1)}）`;
  }
  updateTransportUI('qc', player.target === 'qc' ? player.getCurrentTime() : 0, a.dur, player.isPlaying);
  resEl?.classList.add('show');
}

function hasAnyAnalyzedTrack() {
  return Boolean(state.tracks.voice?.analysis || state.tracks.bgm?.analysis || state.tracks.qc?.analysis);
}

function isCustomConfigValid() {
  return $('platformSel').value !== 'custom' || $('customError').hidden;
}

function updateCopyButtonState() {
  const btn = $('copyBtn');
  if (!btn) return;
  const customValid = isCustomConfigValid();
  const ready = hasAnyAnalyzedTrack() && customValid;
  btn.disabled = !ready;
  btn.title = ready
    ? '複製完整 Premiere Pro Audio Track Mixer 設定清單'
    : customValid ? '請先完成至少一軌分析，再複製設定清單' : '請先修正自訂響度與 True Peak 數值';
}

function rerenderAll() {
  renderBgmStepGuard();
  renderTrack('voice');
  renderTrack('bgm');
  renderMix();
  renderQc();
  updateCopyButtonState();
}

function clearTrackState(tid) {
  if (player.target === tid) {
    player.stop(true);
  }
  state.tracks[tid] = null;
  rerenderAll();
}

// ===== File Preflight & Worker Analysis =====
export async function inspectAudioFile(file, {
  timeoutMs = ANALYSIS_LIMITS.metadataTimeoutMs,
  maxBytes = ANALYSIS_LIMITS.maxBytes,
  maxDuration = ANALYSIS_LIMITS.maxDurationSec
} = {}) {
  let url = null;
  try {
    if (file.size > maxBytes) {
      return {
        allowed: false,
        size: file.size,
        duration: null,
        reason: `檔案 ${(file.size / 1024 / 1024).toFixed(1)} MiB 超過 128 MiB 上限`
      };
    }
    url = URL.createObjectURL(file);
    const duration = await new Promise((resolve, reject) => {
      const audio = document.createElement('audio');
      const timer = setTimeout(() => reject(new Error('無法在 5 秒內確認音檔時長')), timeoutMs);
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        Number.isFinite(audio.duration) && audio.duration >= 0
          ? resolve(audio.duration)
          : reject(new Error('無法確認音檔時長'));
      };
      audio.onerror = () => {
        clearTimeout(timer);
        reject(new Error('無法讀取音檔 metadata'));
      };
      audio.src = url;
    });
    if (duration > maxDuration) {
      return {
        allowed: false,
        size: file.size,
        duration,
        reason: `音檔 ${duration.toFixed(1)} 秒超過 ${maxDuration} 秒上限`
      };
    }
    return { allowed: true, size: file.size, duration, reason: '' };
  } catch (err) {
    return { allowed: false, size: file.size, duration: null, reason: err?.message || '無法確認音檔時長' };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

async function handleFile(tid, file) {
  const runId = ++state.runs[tid];
  workerManager.cancel(`analyze-${tid}`);
  clearTrackState(tid);
  setTrackStatus(tid, '');

  const fb = $('fb-' + tid);
  fb?.classList.add('show');
  $('fn-' + tid).textContent = file.name;
  $('fm-' + tid).textContent = `(${(file.size / 1024 / 1024).toFixed(2)} MB)`;
  setProgressBar(tid, true, '檢查檔案大小與時長…', 0.06);

  try {
    const inspected = await inspectAudioFile(file);
    if (state.runs[tid] !== runId) return;
    if (!inspected.allowed) {
      setProgressBar(tid, false);
      setTrackStatus(tid, `未分析：${inspected.reason}。請匯出不超過五分鐘的代表片段。`, true);
      return;
    }

    $('fm-' + tid).textContent = `(${(inspected.size / 1024 / 1024).toFixed(2)} MB · ${inspected.duration.toFixed(1)} 秒)`;
    setProgressBar(tid, true, '讀取並解碼音訊…', 0.14);

    const ab = await file.arrayBuffer();
    if (state.runs[tid] !== runId) return;

    const ctx = getAudioContext();
    const audioBuffer = await ctx.decodeAudioData(ab);
    if (state.runs[tid] !== runId) return;

    const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
    setProgressBar(tid, true, '背景 Worker 分析中…', 0.22);
    const analysis = await workerManager.analyzeTrack(
      tid,
      audioBuffer,
      (stage, p) => {
        if (state.runs[tid] !== runId) return;
        setProgressBar(tid, true, stage, 0.22 + p * 0.78);
      },
      { targetTp: effTp }
    );
    if (state.runs[tid] !== runId) return;

    state.tracks[tid] = {
      filename: file.name,
      size: file.size,
      audioBuffer,
      analysis
    };

    setProgressBar(tid, false);
    rerenderAll();
    if (tid === 'voice') {
      setTrackStatus(tid, '步驟 1 完成：已鎖定人聲目標與實測頻譜，可點擊波形查核 3 秒原音，或前往步驟 2 上傳 BGM。');
    } else if (tid === 'qc') {
      setTrackStatus(tid, '步驟 3 複檢完成：已依目前目標規範判定交片紅綠燈，可點擊紅燈爆音點直接試聽 3 秒成品原音。');
    } else if (state.tracks.voice?.analysis) {
      setTrackStatus(tid, '步驟 2 完成：已依步驟 1 人聲基準計算 Track Fader 與雙軌避讓 EQ。');
    } else {
      setTrackStatus(tid, 'BGM 單軌估算完成（尚未完成步驟 1 人聲，補齊人聲後將自動重新對齊基準）。');
    }
  } catch (err) {
    if (state.runs[tid] !== runId) return;
    setProgressBar(tid, false);
    if (err instanceof AbortError) {
      setTrackStatus(tid, '已取消分析作業。');
    } else {
      setTrackStatus(tid, `解碼或分析失敗：${err?.message || '未知錯誤'}（請確認瀏覽器支援此音訊格式）`, true);
    }
  }
}

function cancelAnalysis(tid) {
  state.runs[tid]++;
  workerManager.cancel(`analyze-${tid}`);
  setProgressBar(tid, false);
  setTrackStatus(tid, '已取消分析作業。');
}

// ===== Tabs & Navigation =====
function activateTrack(trackId) {
  state.activeTrack = trackId;
  document.querySelectorAll('.tab').forEach(t => {
    const active = t.dataset.track === trackId;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
    t.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('.panel').forEach(p => {
    const active = p.dataset.track === trackId;
    p.classList.toggle('active', active);
    p.hidden = !active;
  });
  document.documentElement.style.setProperty('--accent-track', trackId === 'voice' ? 'var(--voice)' : 'var(--bgm)');
  if (state.tracks[trackId]?.analysis?.waveform) {
    requestAnimationFrame(() => renderTrack(trackId));
  }
}

// ===== Target Settings & Real-Time Recalculation =====
function updateRangeUI() {
  const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
  $('rDisp').textContent = `${state.settings.platform.targetLufs} LUFS（${state.settings.platform.label}）`;
  $('mDisp').textContent = `${effTp.toFixed(1)} dBTP${state.settings.outFmt === 'lossy' ? '（有損壓縮餘裕）' : ''}`;
  rerenderAll();
}

function applyCustomPlatform() {
  const lufsInput = $('cLufs');
  const tpInput = $('cTp');
  const error = $('customError');
  const lufs = lufsInput.valueAsNumber;
  const tp = tpInput.valueAsNumber;
  const lufsValid = Number.isFinite(lufs) && lufs >= -60 && lufs <= 0;
  const tpValid = Number.isFinite(tp) && tp >= -10 && tp <= 0;
  const valid = lufsValid && tpValid;

  lufsInput.setAttribute('aria-invalid', String(!lufsValid));
  tpInput.setAttribute('aria-invalid', String(!tpValid));
  error.hidden = valid;
  error.textContent = valid ? '' : '請輸入目標 LUFS（-60 至 0）與 True Peak（-10 至 0）的有效數值。';
  updateCopyButtonState();
  if (!valid) return false;
  state.settings.platform = { key: 'custom', label: '進階自訂', targetLufs: lufs, targetTp: tp };
  return true;
}

function clearCustomValidation() {
  $('cLufs').setAttribute('aria-invalid', 'false');
  $('cTp').setAttribute('aria-invalid', 'false');
  const error = $('customError');
  error.hidden = true;
  error.textContent = '';
}

// ===== Copy Handlers (Full Checklist & Per-Effect 1-Click Copy) =====
function showCopyButtonFeedback(message, title, duration = 1500) {
  const btn = $('copyBtn');
  clearTimeout(copyFeedbackTimer);
  btn.textContent = message;
  btn.title = title;
  if (!duration) return;
  copyFeedbackTimer = setTimeout(() => {
    btn.innerHTML = copyButtonIdleHtml;
    updateCopyButtonState();
  }, duration);
}

async function writeClipboardText(text) {
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    throw new Error('Clipboard API unavailable');
  }
  await navigator.clipboard.writeText(text);
}

async function copyReport() {
  if (!hasAnyAnalyzedTrack() || !isCustomConfigValid()) return;
  try {
    await writeClipboardText(formatReportText(state));
    showCopyButtonFeedback('已複製清單', '完整 PR Audio Track Mixer 設定清單已複製到剪貼簿');
  } catch {
    showCopyButtonFeedback('複製失敗', '無法存取剪貼簿，請確認瀏覽器權限後重試');
  }
}

async function copySingleEffect(btn) {
  const { scope, fx } = btn.dataset;
  let effectObj = null;
  let trackLabel = 'Track 1';

  if (scope === 'mix') {
    const vs = state.tracks.voice?.analysis;
    const bs = state.tracks.bgm?.analysis;
    if (!vs || !bs) return;
    effectObj = buildEssentialSoundDuckPlan(vs, bs, state.settings).effects.find(e => e.id === fx);
    trackLabel = '選用 Essential Sound';
  } else {
    effectObj = getResolvedChain(scope)?.effects?.find(e => e.id === fx);
    trackLabel = scope === 'voice' ? 'Track 1 人聲' : 'Track 2 BGM';
  }
  if (!effectObj) return;

  const idleText = btn.dataset.idleText || btn.textContent;
  btn.dataset.idleText = idleText;
  try {
    await writeClipboardText(formatEffectCopyText(effectObj, trackLabel));
    btn.textContent = '已複製';
  } catch {
    btn.textContent = '複製失敗';
  }
  setTimeout(() => {
    if (document.contains(btn)) btn.textContent = idleText;
  }, 1500);
}

// ===== Preview Query States (Preserved for E2E & Smoke Checks) =====
function applyPreviewState() {
  const params = new URLSearchParams(window.location.search);
  const preview = params.get('preview');
  const qcModeParam = params.get('qcMode');
  if (qcModeParam && QC_MODES[qcModeParam]) {
    state.settings.qcMode = qcModeParam;
    if ($('qcModeSel')) $('qcModeSel').value = qcModeParam;
  }
  if (!preview) return;

  const winPeaks = new Float32Array(120).fill(-8.0);
  winPeaks[42] = -1.8; // Exceeds company -3.0 dBTP ceiling
  winPeaks[43] = -2.1;

  const voicePreview = makeTestAnalysis({
    kwRms: -18.2,
    tpDb: -1.8,
    smpPkDb: -2.0,
    lra: 12.2,
    noiseFloor: -63.0,
    bands: { rumble: 0.08, lowMid: 0.21, presence: 0.02, sibilance: 0.08 },
    problemTimeline: {
      windowSec: 0.1,
      windowPeakDb: winPeaks,
      sibilanceSegments: [
        { type: 'sibilance', startSec: 8.5, endSec: 9.1, peakSec: 8.8, score: 0.16, label: '齒音偏重', detail: '5–8kHz 瞬態齒音佔比 16%' }
      ],
      noiseSegments: []
    }
  });
  const bgmPreview = makeTestAnalysis({
    kwRms: -15.6,
    tpDb: -4.6,
    lra: 9.5,
    bands: { vocalOverlap: 0.36, lowMid: 0.24, mid: 0.22 }
  });
  const qcWinPeaks = new Float32Array(120).fill(-4.2);
  const qcPreview = makeTestAnalysis({
    kwRms: -14.2,
    tpDb: -3.1,
    smpPkDb: -3.2,
    lra: 8.2,
    noiseFloor: -63.0,
    bands: { rumble: 0.03, lowMid: 0.14, presence: 0.06, sibilance: 0.04, vocalOverlap: 0.15 },
    problemTimeline: {
      windowSec: 0.1,
      windowPeakDb: qcWinPeaks,
      sibilanceSegments: [],
      noiseSegments: [],
      segmentMarkers: []
    }
  });

  hideOverlay();
  if (preview === 'large-file') {
    setTrackStatus('voice', '未分析：檔案 256.0 MiB 超過 128 MiB 上限。請在 PR／AU 匯出不超過五分鐘的代表片段。', true);
    activateTrack('voice');
    return;
  }
  if (preview === 'loading') {
    showOverlay('音訊診斷分析中，請勿關閉網頁…');
    return;
  }
  if (preview === 'error-voice') {
    setTrackStatus('voice', '解碼失敗：Preview 狀態，模擬瀏覽器不支援此格式', true);
    activateTrack('voice');
    return;
  }
  if (preview === 'error-bgm') {
    setTrackStatus('bgm', '解碼失敗：Preview 狀態，模擬瀏覽器不支援此格式', true);
    activateTrack('bgm');
    return;
  }
  if (preview === 'error-qc') {
    setTrackStatus('qc', '解碼失敗：Preview 狀態，模擬瀏覽器不支援此格式', true);
    activateTrack('voice');
    return;
  }
  if (preview === 'voice' || preview === 'both' || preview === 'qc') {
    $('fb-voice').classList.add('show');
    $('fn-voice').textContent = 'preview-voice.wav';
    $('fm-voice').textContent = '(Preview)';
    state.tracks.voice = { filename: 'preview-voice.wav', size: 0, audioBuffer: null, analysis: voicePreview };
  }
  if (preview === 'bgm' || preview === 'both' || preview === 'qc') {
    $('fb-bgm').classList.add('show');
    $('fn-bgm').textContent = 'preview-bgm.wav';
    $('fm-bgm').textContent = '(Preview)';
    state.tracks.bgm = { filename: 'preview-bgm.wav', size: 0, audioBuffer: null, analysis: bgmPreview };
  }
  if (preview === 'qc') {
    $('fb-qc').classList.add('show');
    $('fn-qc').textContent = 'preview-delivery-qc.wav';
    $('fm-qc').textContent = '(Preview)';
    state.tracks.qc = { filename: 'preview-delivery-qc.wav', size: 0, audioBuffer: null, analysis: qcPreview };
  }
  rerenderAll();
  activateTrack(preview === 'bgm' ? 'bgm' : 'voice');
}

// ===== Event Wiring =====
function bindDropZone(tid) {
  const drop = $('drop-' + tid);
  const fi = $('fi-' + tid);
  const chooseFile = () => { fi.value = ''; fi.click(); };
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) handleFile(tid, f); });
  drop.addEventListener('click', chooseFile);
  drop.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseFile(); }
  });
  fi.addEventListener('change', e => { if (e.target.files[0]) handleFile(tid, e.target.files[0]); });
}

function bindWaveformAndMarkers(tid) {
  const canvas = $('wf-' + tid);
  if (canvas) {
    canvas.addEventListener('click', e => {
      const session = state.tracks[tid];
      if (!session?.audioBuffer) return;
      const rect = canvas.getBoundingClientRect();
      const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const timeSec = ratio * session.audioBuffer.duration;
      player.playSegment(tid, session.audioBuffer, timeSec, 3.0);
    });
  }

  const markersEl = $('wf-markers-' + tid);
  if (markersEl) {
    markersEl.addEventListener('click', e => {
      const chip = e.target.closest('.wf-chip');
      if (!chip) return;
      const timeSec = Number(chip.dataset.time);
      if (!Number.isFinite(timeSec)) return;
      const session = state.tracks[tid];
      if (session?.audioBuffer) {
        player.playSegment(tid, session.audioBuffer, timeSec, 3.0);
      } else if (session?.analysis?.waveform) {
        // Preview fallback without AudioBuffer: highlight segment visually
        const dur = session.analysis.dur || 1;
        const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
        const resolved = resolveProblemMarkers(session.analysis, effTp, { includeSegmentMarkers: tid === 'voice' });
        const endSec = clamp(timeSec + 3.0, 0, dur);
        drawWaveform($('wf-' + tid), session.analysis.waveform, {
          trackId: tid,
          progressRatio: timeSec / dur,
          durationSec: dur,
          markers: resolved.all,
          activeSegment: { startSec: timeSec, endSec }
        });
        const segEl = $('seg-' + tid);
        if (segEl) segEl.textContent = `標記 ${formatTime(timeSec)}–${formatTime(endSec)}`;
      }
    });
  }
}

function bindDelegatedActions() {
  document.addEventListener('click', e => {
    const copyFxBtn = e.target.closest('.btn-copy-fx');
    if (copyFxBtn) {
      void copySingleEffect(copyFxBtn);
      return;
    }
  });

  // Chain node jump-scroll delegation
  ['chain-voice', 'chain-bgm'].forEach(id => {
    $(id)?.addEventListener('click', e => {
      const btn = e.target.closest('button.chain-node.active');
      if (!btn) return;
      const { fx, tr } = btn.dataset;
      const target = $(`fx-${tr}-${fx}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
}

function bindSpaceShortcut() {
  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target && target.closest('input, textarea, select, button, a, summary, [contenteditable], [role="button"], .drop')) {
      return;
    }
    const activeTid = (player.target && state.tracks[player.target]?.audioBuffer)
      ? player.target
      : state.activeTrack;
    const session = state.tracks[activeTid];
    if (!session?.audioBuffer) return;
    e.preventDefault();
    player.togglePlay(activeTid, session.audioBuffer);
  });
}

function setCalStatus(msg, isError = false) {
  const el = $('calStatus');
  if (!el) return;
  el.textContent = msg || '';
  el.style.color = isError ? '#fca5a5' : '';
}

function bindCalibrationActions() {
  $('qcModeSel')?.addEventListener('change', e => {
    const mode = e.target.value;
    state.settings.qcMode = QC_MODES[mode] ? mode : DEFAULT_QC_MODE;
    renderQc();
  });

  $('calSaveBtn')?.addEventListener('click', () => {
    const session = state.tracks.qc;
    if (!session?.analysis || !isCustomConfigValid()) return;
    const qcResult = evaluateDeliveryQc(session.analysis, state.settings, {
      voice: state.tracks.voice?.analysis || null,
      bgm: state.tracks.bgm?.analysis || null
    });
    const noteEl = $('calNoteInput');
    const entry = buildCalibrationEntry(state, qcResult, noteEl ? noteEl.value : '');
    const res = appendCalibrationEntry(entry);
    if (noteEl) noteEl.value = '';
    renderCalibrationSection();
    if (res.ok) {
      setCalStatus(`已記錄此次去識別化複檢結果（目前共 ${res.entries.length} 筆，不含任何原始檔名）。`);
    } else {
      setCalStatus('無法寫入瀏覽器 localStorage，請確認未封鎖本機儲存空間。', true);
    }
  });

  $('calCopyMdBtn')?.addEventListener('click', async () => {
    const entries = loadCalibrationLog();
    if (!entries.length) return;
    try {
      await writeClipboardText(formatCalibrationMarkdown(entries));
      setCalStatus(`已複製 Markdown 校準報告（共 ${entries.length} 筆，去識別化）。`);
    } catch {
      setCalStatus('複製 Markdown 失敗，請確認剪貼簿權限後重試。', true);
    }
  });

  $('calExportJsonBtn')?.addEventListener('click', () => {
    const entries = loadCalibrationLog();
    if (!entries.length) return;
    const jsonText = serializeCalibrationJson(entries);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'audio-qc-calibration-log.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCalStatus(`已匯出 audio-qc-calibration-log.json（共 ${entries.length} 筆，去識別化）。`);
  });

  $('calClearBtn')?.addEventListener('click', () => {
    clearCalibrationLog();
    renderCalibrationSection();
    setCalStatus('已清空本機校準紀錄。');
  });

  $('calList')?.addEventListener('click', e => {
    const delBtn = e.target.closest('.btn-cal-del');
    if (!delBtn) return;
    const id = delBtn.dataset.calId;
    if (!id) return;
    const next = deleteCalibrationEntry(id);
    renderCalibrationSection();
    setCalStatus(`已刪除單筆校準紀錄（剩餘 ${next.length} 筆）。`);
  });
}

function init() {
  copyButtonIdleHtml = $('copyBtn').innerHTML;
  $('versionBadge').textContent = `v${APP_VERSION} · 更新 ${APP_UPDATED_AT}`;
  syncTopbarHeightVar();

  bindDropZone('voice');
  bindDropZone('bgm');
  bindDropZone('qc');
  bindWaveformAndMarkers('voice');
  bindWaveformAndMarkers('bgm');
  bindWaveformAndMarkers('qc');
  bindDelegatedActions();
  bindCalibrationActions();
  bindSpaceShortcut();

  document.querySelectorAll('.rl').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.t);
      if (input) { input.value = ''; input.click(); }
    });
  });

  // Track Tabs + Keyboard navigation
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => activateTrack(tab.dataset.track));
    tab.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const tabs = [...document.querySelectorAll('.tab')];
      const current = tabs.indexOf(tab);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (current + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      activateTrack(tabs[next].dataset.track);
      tabs[next].focus();
    });
  });

  // Step CTA & Guard navigation
  $('toStep2Btn')?.addEventListener('click', () => {
    activateTrack('bgm');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('goStep1Btn')?.addEventListener('click', () => {
    activateTrack('voice');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Top nav jump links
  document.querySelectorAll('[data-nav-track]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.navTrack;
      if (t === 'mix') {
        const det = $('essentialSoundDetails');
        if (det) det.open = true;
        $('mixSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (t === 'qc') {
        $('qcSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        activateTrack(t);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  // Target & format controls (100% real-time recalculation)
  $('platformSel').addEventListener('change', e => {
    const key = e.target.value;
    const details = $('customDetails');
    if (key === 'custom') {
      if (details) details.open = true;
      if (!applyCustomPlatform()) return;
    } else {
      if (details) details.open = false;
      state.settings.platform = PLATFORM_PRESETS[key] || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
      clearCustomValidation();
      updateCopyButtonState();
    }
    updateRangeUI();
  });

  $('outFmtSel').addEventListener('change', e => {
    state.settings.outFmt = e.target.value;
    updateRangeUI();
  });

  $('duckTypeSel').addEventListener('change', e => {
    state.settings.duckType = e.target.value;
    updateRangeUI();
  });

  ['cLufs', 'cTp'].forEach(id => $(id).addEventListener('input', () => {
    if ($('platformSel').value !== 'custom') {
      $('platformSel').value = 'custom';
    }
    if (!applyCustomPlatform()) return;
    updateRangeUI();
  }));

  // Raw Inspection Player controls
  ['voice', 'bgm', 'qc'].forEach(scope => {
    $('play-' + scope)?.addEventListener('click', () => {
      const buf = state.tracks[scope]?.audioBuffer;
      if (buf) player.togglePlay(scope, buf);
    });
    $('loop-' + scope)?.addEventListener('click', () => {
      player.setLoop(!player.loopSegment);
      syncLoopButtons();
    });
  });

  $('cancel-voice')?.addEventListener('click', () => cancelAnalysis('voice'));
  $('cancel-bgm')?.addEventListener('click', () => cancelAnalysis('bgm'));
  $('cancel-qc')?.addEventListener('click', () => cancelAnalysis('qc'));

  $('copyBtn').addEventListener('click', () => void copyReport());

  // Responsive waveform redraw & sticky topbar height sync
  window.addEventListener('resize', () => {
    syncTopbarHeightVar();
    ['voice', 'bgm', 'qc'].forEach(tid => {
      const session = state.tracks[tid];
      if (session?.analysis?.waveform) {
        const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
        const resolved = resolveProblemMarkers(session.analysis, effTp, { includeSegmentMarkers: tid === 'voice' });
        const seg = player.target === tid ? player.getSegment() : null;
        drawWaveform($('wf-' + tid), session.analysis.waveform, {
          trackId: tid,
          progressRatio: player.target === tid ? player.getCurrentTime() / Math.max(session.analysis.dur, 0.01) : 0,
          durationSec: session.analysis.dur,
          markers: resolved.all,
          activeSegment: seg && seg.active ? seg : null
        });
      }
    });
  });

  // Initial state
  renderChain($('chain-voice'), {}, 'voice');
  renderChain($('chain-bgm'), {}, 'bgm');
  syncLoopButtons();
  updateRangeUI();
  applyPreviewState();
  renderCalibrationSection();
  updateCopyButtonState();
}

init();

// Expose clean diagnostic handle for automated tests
window.__AudioTuningApp = {
  version: APP_VERSION,
  updatedAt: APP_UPDATED_AT,
  getState: () => state,
  buildReportData: () => buildReportData(state),
  formatReportText: () => formatReportText(state),
  formatEffectCopyText,
  getPlayer: () => player,
  getCalibrationLog: () => loadCalibrationLog()
};
