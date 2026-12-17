import {
  ANALYSIS_LIMITS,
  APP_UPDATED_AT,
  APP_VERSION,
  BGM_LEVEL_MODES,
  PLATFORM_PRESETS,
  clamp
} from './config.js';
import { LiveAuditionEngine, renderTrackOffline } from './audio/live-engine.js';
import {
  buildBgmChain,
  buildMixPlan,
  buildReportData,
  buildTrackReport,
  buildVoiceChain,
  diagBgm,
  diagVoice,
  formatReportText,
  getEffectiveTp,
  makeTestAnalysis
} from './rules/engine.js';
import {
  formatControlValue,
  renderChain,
  renderDiags,
  renderExportVerification,
  renderFxList,
  renderMetrics,
  renderMixSection,
  renderSpectrum,
  renderTrackSummary
} from './ui/renderers.js';
import { drawWaveform, formatTime } from './ui/waveform.js';
import { AbortError, AudioWorkerManager } from './workers/worker-client.js';

// ===== Application State =====
const state = {
  activeTrack: 'voice',
  settings: {
    platform: PLATFORM_PRESETS.youtube,
    outFmt: 'wav',
    duckType: 'vlog',
    mixAlignMode: 'target', // 'target' | 'raw'
    bgmLevelMode: 'keep',   // 'keep' | 'reference' | 'bed'
    exportBitDepth: 24
  },
  tracks: {
    voice: null, // { filename, size, audioBuffer, analysis, overrides, lastExport }
    bgm: null
  },
  mixOverrides: {},
  runs: { voice: 0, bgm: 0 },
  exporting: { voice: false, bgm: false }
};

let audioCtx = null;
const workerManager = new AudioWorkerManager();
const audition = new LiveAuditionEngine();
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

// ===== Chain & Live Audio Helpers =====
function getResolvedChain(trackId) {
  const session = state.tracks[trackId];
  if (!session?.analysis) return null;
  if (trackId === 'voice') {
    return buildVoiceChain(session.analysis, state.settings, session.overrides);
  }
  return buildBgmChain(session.analysis, state.settings, session.overrides, state.tracks.voice?.analysis || null);
}

function getAuditionConfig(target) {
  if (target === 'voice') {
    const s = state.tracks.voice;
    const chain = getResolvedChain('voice');
    if (!s?.audioBuffer || !chain) return null;
    return { target: 'voice', voiceBuffer: s.audioBuffer, effectiveSettings: chain.effectiveSettings };
  }
  if (target === 'bgm') {
    const s = state.tracks.bgm;
    const chain = getResolvedChain('bgm');
    if (!s?.audioBuffer || !chain) return null;
    return { target: 'bgm', bgmBuffer: s.audioBuffer, effectiveSettings: chain.effectiveSettings };
  }
  return null;
}

function updateTransportUI(scope, currentSec = 0, durationSec = 0, playing = false) {
  const playBtn = $('play-' + scope);
  const timeEl = $('time-' + scope);
  if (playBtn) {
    const isActiveTarget = playing && audition.target === scope;
    playBtn.textContent = isActiveTarget ? '暫停' : '試聽播放';
    playBtn.setAttribute('aria-pressed', String(isActiveTarget));
  }
  if (timeEl) {
    const dur = durationSec || state.tracks[scope]?.analysis?.dur || 0;
    const cur = audition.target === scope ? currentSec : 0;
    timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  }
  if ((scope === 'voice' || scope === 'bgm') && state.tracks[scope]?.analysis?.waveform) {
    const dur = durationSec || state.tracks[scope].analysis.dur || 1;
    const ratio = audition.target === scope && dur > 0 ? currentSec / dur : 0;
    drawWaveform($('wf-' + scope), state.tracks[scope].analysis.waveform, {
      trackId: scope,
      progressRatio: ratio,
      mode: audition.mode
    });
  }
}

function syncAllModeButtons() {
  document.querySelectorAll('.ab-btn').forEach(btn => {
    const active = btn.dataset.mode === audition.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  ['voice', 'bgm'].forEach(tid => {
    if (state.tracks[tid]?.analysis?.waveform) {
      const dur = state.tracks[tid].analysis.dur || 1;
      const ratio = audition.target === tid ? audition.getCurrentTime() / dur : 0;
      drawWaveform($('wf-' + tid), state.tracks[tid].analysis.waveform, {
        trackId: tid,
        progressRatio: ratio,
        mode: audition.mode
      });
    }
  });
}

audition.onTimeUpdate = (cur, dur, playing) => {
  if (audition.target) updateTransportUI(audition.target, cur, dur, playing);
};
audition.onEnded = () => {
  ['voice', 'bgm'].forEach(sc => updateTransportUI(sc, 0, 0, false));
};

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

  renderChain($('chain-' + trackId), chain.flags, trackId);
  renderTrackSummary($('sum-' + trackId), report);
  renderMetrics($('mg-' + trackId), a, state.settings);
  drawWaveform($('wf-' + trackId), a.waveform, {
    trackId,
    progressRatio: audition.target === trackId ? audition.getCurrentTime() / Math.max(a.dur, 0.01) : 0,
    mode: audition.mode
  });
  renderSpectrum($('sp-' + trackId), a.specRatio);
  renderDiags($('dl-' + trackId), diags);
  renderFxList($('fl-' + trackId), chain.effects, trackId);
  renderExportVerification(
    $('verify-' + trackId),
    a,
    session.lastExport,
    session.lastExport?.targetLufs !== undefined
      ? session.lastExport.targetLufs
      : (trackId === 'voice' ? state.settings.platform.targetLufs : chain.levelPlan?.targetLufs ?? null),
    effTp
  );

  // Update transport & export button availability (preview fixtures without real AudioBuffer still render UI cleanly)
  const hasAudio = Boolean(session.audioBuffer);
  const playBtn = $('play-' + trackId);
  const exportBtn = $('export-' + trackId);
  if (playBtn) {
    playBtn.disabled = !hasAudio;
    playBtn.title = hasAudio ? '即時 A/B 試聽原始與調音效果' : 'Preview 模式無音訊緩衝，上傳真實音檔即可試聽';
  }
  if (exportBtn) {
    exportBtn.disabled = !hasAudio || state.exporting[trackId];
    exportBtn.title = hasAudio ? '套用目前效果鏈與 Look-Ahead Limiter 並獨立輸出 WAV' : '請上傳音檔以獨立輸出 WAV';
  }
  const targetBadge = $('delta-' + trackId);
  if (targetBadge) {
    if (trackId === 'voice') {
      targetBadge.textContent = `${a.kwRms.toFixed(1)} → ${state.settings.platform.targetLufs} LUFS`;
    } else {
      const lp = chain.levelPlan;
      targetBadge.textContent = lp && Number.isFinite(lp.targetLufs)
        ? `${a.kwRms.toFixed(1)} → ${lp.targetLufs.toFixed(1)} LUFS · ${lp.modeMeta.short}`
        : `${a.kwRms.toFixed(1)} LUFS · 保留原曲 · 上限 ${effTp} dBTP`;
    }
  }
  updateTransportUI(trackId, audition.target === trackId ? audition.getCurrentTime() : 0, a.dur, audition.isPlaying);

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

  const mixPlan = buildMixPlan(vs.analysis, bs.analysis, state.settings, state.mixOverrides);
  renderMixSection(
    {
      mixBars: $('mixBars'),
      mixNote: $('mixNote'),
      mixFxList: $('fl-mix')
    },
    vs.analysis,
    bs.analysis,
    mixPlan
  );
}

function hasAnyAnalyzedTrack() {
  return Boolean(state.tracks.voice?.analysis || state.tracks.bgm?.analysis);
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
    ? '複製完整分析與調音參數報告'
    : customValid ? '請先完成至少一軌分析，再複製報告' : '請先修正自訂響度與 True Peak 數值';
}

function rerenderAll() {
  renderTrack('voice');
  renderTrack('bgm');
  renderMix();
  updateCopyButtonState();
  if (audition.isPlaying && audition.target) {
    const cfg = getAuditionConfig(audition.target);
    if (cfg) audition.refreshLiveParams(cfg);
  }
}

function clearTrackState(tid) {
  if (audition.target === tid) {
    audition.stop(true);
  }
  state.tracks[tid] = null;
  renderTrack(tid);
  // If voice changed/cleared, BGM cross-track masking needs re-evaluation
  if (tid === 'voice' && state.tracks.bgm?.analysis) renderTrack('bgm');
  renderMix();
  updateCopyButtonState();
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

    setProgressBar(tid, true, '背景 Worker 分析中…', 0.22);
    const analysis = await workerManager.analyzeTrack(tid, audioBuffer, (stage, p) => {
      if (state.runs[tid] !== runId) return;
      setProgressBar(tid, true, stage, 0.22 + p * 0.78);
    });
    if (state.runs[tid] !== runId) return;

    state.tracks[tid] = {
      filename: file.name,
      size: file.size,
      audioBuffer,
      analysis,
      overrides: {},
      lastExport: null
    };

    setProgressBar(tid, false);
    rerenderAll();
    setTrackStatus(tid, '分析完成：可直接 A/B 試聽調音結果或獨立匯出無損 WAV。');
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

// ===== Independent Stem WAV Export Pipeline =====
function buildExportFilename(originalName, suffix) {
  const base = String(originalName || 'audio').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_');
  return `${base}_${suffix}.wav`;
}

function triggerWavDownload(wavBuffer, filename) {
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function exportSingleTrack(tid) {
  const session = state.tracks[tid];
  const chain = getResolvedChain(tid);
  if (!session?.audioBuffer || !chain || state.exporting[tid]) return;

  state.exporting[tid] = true;
  renderTrack(tid);
  setProgressBar(`export-${tid}`, true, '離線套用 EQ / 壓縮效果鏈…', 0.15);

  try {
    const rendered = await renderTrackOffline(session.audioBuffer, tid, chain.effectiveSettings);
    const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
    const bitDepth = state.settings.exportBitDepth;

    const bgmLevelPlan = tid === 'bgm' ? chain.levelPlan : null;
    const options = tid === 'voice'
      ? {
          targetLufs: chain.effectiveSettings.targetLufs,
          ceilingDbtp: chain.effectiveSettings.limiter.ceilingDbtp,
          applyLimiter: chain.effectiveSettings.limiter.enabled,
          applyLoudnessTrim: chain.effectiveSettings.clipGainDb !== undefined && chain.flags.clipgain,
          noiseGate: chain.effectiveSettings.denoise.enabled
            ? {
                enabled: true,
                thresholdDb: chain.effectiveSettings.denoise.thresholdDb,
                reductionDb: clamp(chain.effectiveSettings.denoise.amountPct * 0.15, 2, 12)
              }
            : null,
          bitDepth
        }
      : {
          targetLufs: bgmLevelPlan?.targetLufs ?? null,
          ceilingDbtp: effTp,
          applyLimiter: true,
          applyLoudnessTrim: Boolean(bgmLevelPlan?.applyLoudnessTrim),
          noiseGate: null,
          bitDepth
        };

    const result = await workerManager.finalizeExport(
      `export-${tid}`,
      rendered.channels,
      rendered.sampleRate,
      options,
      (stage, p) => setProgressBar(`export-${tid}`, true, stage, 0.25 + p * 0.75)
    );

    const suffix = tid === 'voice'
      ? `tuned_${state.settings.platform.targetLufs}LUFS`
      : bgmLevelPlan && Number.isFinite(bgmLevelPlan.targetLufs)
      ? `${bgmLevelPlan.modeMeta.suffix}_${bgmLevelPlan.targetLufs}LUFS`
      : (bgmLevelPlan?.modeMeta?.suffix || 'bgm_keep');

    const outName = buildExportFilename(session.filename, suffix);
    triggerWavDownload(result.wavBuffer, outName);

    session.lastExport = {
      filename: outName,
      bitDepth,
      targetLufs: options.targetLufs,
      modeLabel: tid === 'bgm' ? bgmLevelPlan?.modeMeta?.label || '' : '',
      afterStats: result.afterStats
    };
    setProgressBar(`export-${tid}`, false);
    setTrackStatus(tid, `已完成獨立分軌輸出：${outName}（實測 ${result.afterStats.kwRms.toFixed(1)} LUFS / ${result.afterStats.tpDb.toFixed(1)} dBTP）`);
  } catch (err) {
    setProgressBar(`export-${tid}`, false);
    if (err instanceof AbortError) {
      setTrackStatus(tid, '已取消匯出作業。');
    } else {
      setTrackStatus(tid, `匯出失敗：${err?.message || '未知錯誤'}`, true);
    }
  } finally {
    state.exporting[tid] = false;
    renderTrack(tid);
  }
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
  // Redraw waveform when panel becomes visible so canvas width matches layout
  if (state.tracks[trackId]?.analysis?.waveform) {
    requestAnimationFrame(() => renderTrack(trackId));
  }
}

// ===== Target Settings & Custom Validation =====
function updateRangeUI() {
  const effTp = getEffectiveTp(state.settings.platform, state.settings.outFmt);
  $('rDisp').textContent = `${state.settings.platform.targetLufs} LUFS（${state.settings.platform.label}）`;
  $('mDisp').textContent = `${effTp} dBTP${state.settings.outFmt === 'lossy' ? '（有損壓縮餘裕）' : ''}`;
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
  state.settings.platform = { key: 'custom', label: '自訂', targetLufs: lufs, targetTp: tp };
  return true;
}

function clearCustomValidation() {
  $('cLufs').setAttribute('aria-invalid', 'false');
  $('cTp').setAttribute('aria-invalid', 'false');
  const error = $('customError');
  error.hidden = true;
  error.textContent = '';
}

// ===== Copy Report =====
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

async function copyReport() {
  if (!hasAnyAnalyzedTrack() || !isCustomConfigValid()) return;
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      throw new Error('Clipboard API unavailable');
    }
    await navigator.clipboard.writeText(formatReportText(state));
    showCopyButtonFeedback('已複製報告', '完整分析與調音參數報告已複製到剪貼簿');
  } catch {
    showCopyButtonFeedback('複製失敗', '無法存取剪貼簿，請確認瀏覽器權限後重試');
  }
}

// ===== Preview Query States (Preserved for E2E & Smoke Checks) =====
function applyPreviewState() {
  const preview = new URLSearchParams(window.location.search).get('preview');
  if (!preview) return;

  const voicePreview = makeTestAnalysis({
    kwRms: -18.2,
    tpDb: -3.4,
    lra: 10.2,
    bands: { presence: 0.04, sibilance: 0.05 }
  });
  const bgmPreview = makeTestAnalysis({
    kwRms: -15.6,
    tpDb: -4.6,
    lra: 9.5,
    bands: { vocalOverlap: 0.36, lowMid: 0.24, mid: 0.22 }
  });

  hideOverlay();
  if (preview === 'large-file') {
    setTrackStatus('voice', '未分析：檔案 256.0 MiB 超過 128 MiB 上限。請在 PR／AU 匯出不超過五分鐘的代表片段。', true);
    activateTrack('voice');
    return;
  }
  if (preview === 'loading') {
    showOverlay('智慧調音分析中，請勿關閉網頁…');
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
  if (preview === 'voice' || preview === 'both') {
    $('fb-voice').classList.add('show');
    $('fn-voice').textContent = 'preview-voice.wav';
    $('fm-voice').textContent = '(Preview)';
    state.tracks.voice = { filename: 'preview-voice.wav', size: 0, audioBuffer: null, analysis: voicePreview, overrides: {}, lastExport: null };
  }
  if (preview === 'bgm' || preview === 'both') {
    $('fb-bgm').classList.add('show');
    $('fn-bgm').textContent = 'preview-bgm.wav';
    $('fm-bgm').textContent = '(Preview)';
    state.tracks.bgm = { filename: 'preview-bgm.wav', size: 0, audioBuffer: null, analysis: bgmPreview, overrides: {}, lastExport: null };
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

function bindWaveformSeek(tid) {
  const canvas = $('wf-' + tid);
  if (!canvas) return;
  const seekAtEvent = e => {
    const session = state.tracks[tid];
    if (!session?.audioBuffer) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const timeSec = ratio * session.audioBuffer.duration;
    if (audition.target !== tid) {
      const cfg = getAuditionConfig(tid);
      if (cfg) audition.play(cfg, timeSec);
    } else {
      audition.seek(timeSec);
    }
  };
  canvas.addEventListener('click', seekAtEvent);
}

function bindEffectInteractions() {
  document.addEventListener('change', e => {
    const cb = e.target.closest('.fx-enable-cb');
    if (cb) {
      const { scope, fx } = cb.dataset;
      const session = state.tracks[scope];
      if (!session) return;
      session.overrides[fx] = { ...(session.overrides[fx] || {}), enabled: cb.checked };
      rerenderAll();
      return;
    }
    const range = e.target.closest('.fx-range');
    if (range) {
      const { scope } = range.dataset;
      if (scope === 'mix') renderMix();
      else rerenderAll();
    }
  });

  document.addEventListener('input', e => {
    const range = e.target.closest('.fx-range');
    if (!range) return;
    const { scope, fx, key } = range.dataset;
    const val = Number(range.value);
    if (!Number.isFinite(val)) return;

    if (scope === 'mix') {
      state.mixOverrides[fx] = {
        ...(state.mixOverrides[fx] || {}),
        values: { ...(state.mixOverrides[fx]?.values || {}), [key]: val }
      };
      const valEl = range.parentElement?.querySelector('.fx-slider-val');
      if (valEl) {
        const vs = state.tracks.voice?.analysis;
        const bs = state.tracks.bgm?.analysis;
        const plan = vs && bs ? buildMixPlan(vs, bs, state.settings, state.mixOverrides) : null;
        const ctrl = plan?.effects?.[0]?.controls?.find(c => c.key === key);
        valEl.textContent = ctrl ? formatControlValue(ctrl) : range.value;
      }
      return;
    }

    const session = state.tracks[scope];
    if (!session) return;
    session.overrides[fx] = {
      ...(session.overrides[fx] || {}),
      enabled: true,
      values: { ...(session.overrides[fx]?.values || {}), [key]: val }
    };
    const chain = getResolvedChain(scope);
    const fxObj = chain?.effects?.find(item => item.id === fx);
    const ctrl = fxObj?.controls?.find(c => c.key === key);
    const valEl = range.parentElement?.querySelector('.fx-slider-val');
    if (valEl) valEl.textContent = ctrl ? formatControlValue(ctrl) : range.value;
    if (audition.isPlaying && audition.target === scope) {
      const cfg = getAuditionConfig(scope);
      if (cfg) audition.refreshLiveParams(cfg);
    }
  });

  // Chain node jump-scroll delegation
  ['chain-voice', 'chain-bgm'].forEach(id => {
    $(id)?.addEventListener('click', e => {
      const btn = e.target.closest('button.chain-node.active');
      if (!btn) return;
      const { fx, tr } = btn.dataset;
      const target = fx === 'duck' ? $('mixSection') : $(`fx-${tr}-${fx}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
}

function init() {
  copyButtonIdleHtml = $('copyBtn').innerHTML;
  $('versionBadge').textContent = `v${APP_VERSION} · 更新 ${APP_UPDATED_AT}`;

  bindDropZone('voice');
  bindDropZone('bgm');
  bindWaveformSeek('voice');
  bindWaveformSeek('bgm');
  bindEffectInteractions();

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

  // Top nav jump links
  document.querySelectorAll('[data-nav-track]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.navTrack;
      if (t === 'mix') {
        $('mixSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        activateTrack(t);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  // Target & format controls
  $('platformSel').addEventListener('change', e => {
    const key = e.target.value;
    $('customRow').classList.toggle('show', key === 'custom');
    if (key === 'custom') {
      if (!applyCustomPlatform()) return;
    } else {
      state.settings.platform = PLATFORM_PRESETS[key];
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
    state.mixOverrides = {};
    rerenderAll();
  });

  $('bitDepthSel')?.addEventListener('change', e => {
    state.settings.exportBitDepth = Number(e.target.value) === 16 ? 16 : 24;
  });

  $('mixAlignSel')?.addEventListener('change', e => {
    state.settings.mixAlignMode = e.target.value === 'raw' ? 'raw' : 'target';
    state.mixOverrides = {};
    rerenderAll();
  });

  $('bgmLevelModeSel')?.addEventListener('change', e => {
    const val = e.target.value;
    state.settings.bgmLevelMode = BGM_LEVEL_MODES[val] ? val : 'keep';
    state.mixOverrides = {};
    rerenderAll();
  });

  ['cLufs', 'cTp'].forEach(id => $(id).addEventListener('input', () => {
    if ($('platformSel').value !== 'custom' || !applyCustomPlatform()) return;
    updateRangeUI();
  }));

  // Play / A/B Toggle / Export / Reset / Cancel buttons
  ['voice', 'bgm'].forEach(scope => {
    $('play-' + scope)?.addEventListener('click', () => {
      if (audition.isPlaying && audition.target === scope) {
        audition.stop(false);
        updateTransportUI(scope, audition.offsetSec, audition.durationSec, false);
        return;
      }
      const cfg = getAuditionConfig(scope);
      if (cfg) audition.play(cfg);
    });
  });

  document.querySelectorAll('.ab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      audition.setMode(btn.dataset.mode);
      syncAllModeButtons();
    });
  });

  $('export-voice')?.addEventListener('click', () => void exportSingleTrack('voice'));
  $('export-bgm')?.addEventListener('click', () => void exportSingleTrack('bgm'));

  $('reset-voice')?.addEventListener('click', () => {
    if (state.tracks.voice) {
      state.tracks.voice.overrides = {};
      rerenderAll();
    }
  });
  $('reset-bgm')?.addEventListener('click', () => {
    if (state.tracks.bgm) {
      state.tracks.bgm.overrides = {};
      rerenderAll();
    }
  });
  $('reset-mix')?.addEventListener('click', () => {
    state.mixOverrides = {};
    renderMix();
  });

  $('cancel-voice')?.addEventListener('click', () => cancelAnalysis('voice'));
  $('cancel-bgm')?.addEventListener('click', () => cancelAnalysis('bgm'));
  $('cancel-export-voice')?.addEventListener('click', () => workerManager.cancel('export-voice'));
  $('cancel-export-bgm')?.addEventListener('click', () => workerManager.cancel('export-bgm'));

  $('copyBtn').addEventListener('click', () => void copyReport());

  // Responsive waveform redraw
  window.addEventListener('resize', () => {
    ['voice', 'bgm'].forEach(tid => {
      if (state.tracks[tid]?.analysis?.waveform) {
        drawWaveform($('wf-' + tid), state.tracks[tid].analysis.waveform, {
          trackId: tid,
          progressRatio: audition.target === tid ? audition.getCurrentTime() / Math.max(state.tracks[tid].analysis.dur, 0.01) : 0,
          mode: audition.mode
        });
      }
    });
  });

  // Initial state
  renderChain($('chain-voice'), {}, 'voice');
  renderChain($('chain-bgm'), {}, 'bgm');
  syncAllModeButtons();
  updateRangeUI();
  applyPreviewState();
  updateCopyButtonState();
}

init();

// Expose clean diagnostic handle for automated tests
window.__AudioTuningApp = {
  version: APP_VERSION,
  updatedAt: APP_UPDATED_AT,
  getState: () => state,
  buildReportData: () => buildReportData(state),
  formatReportText: () => formatReportText(state)
};
