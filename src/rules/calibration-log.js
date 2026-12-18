import {
  APP_VERSION,
  CALIBRATION_LOG_KEY,
  CALIBRATION_LOG_MAX,
  QC_MODES,
  round1
} from '../config.js';
import { buildBgmChain, buildVoiceChain } from './engine.js';

const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

function sanitizeNote(note = '') {
  return String(note ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 200);
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function makeEntryId() {
  return `cal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function buildCalibrationEntry(state, qcResult, note = '', options = {}) {
  const qa = state?.tracks?.qc?.analysis;
  if (!qa || !qcResult) return null;

  const qcMode = QC_MODES[qcResult.qcMode] ? qcResult.qcMode : 'mix';
  const va = state?.tracks?.voice?.analysis || null;
  const ba = state?.tracks?.bgm?.analysis || null;
  const settings = state?.settings || {};

  const sourceLufs = qcMode === 'bgm'
    ? (ba && Number.isFinite(ba.kwRms) ? round1(ba.kwRms) : null)
    : (va && Number.isFinite(va.kwRms) ? round1(va.kwRms) : null);

  let sourceMetrics = null;
  if (qcMode === 'voice' && va) {
    sourceMetrics = {
      track: 'voice',
      lufs: round1(va.kwRms),
      tpDb: round1(va.tpDb),
      lra: round1(va.lra),
      lowMidPct: round1((va.bands?.lowMid || 0) * 100),
      sibilancePct: round1((va.bands?.sibilance || 0) * 100),
      noiseFloorDb: round1(va.noiseFloor)
    };
  } else if (qcMode === 'bgm' && ba) {
    sourceMetrics = {
      track: 'bgm',
      lufs: round1(ba.kwRms),
      tpDb: round1(ba.tpDb),
      lra: round1(ba.lra),
      lowMidPct: round1((ba.bands?.lowMid || 0) * 100),
      vocalOverlapPct: round1((ba.bands?.vocalOverlap || 0) * 100)
    };
  } else if (qcMode === 'mix' && (va || ba)) {
    sourceMetrics = {
      track: 'mix_sources',
      ...(va ? {
        voice: {
          lufs: round1(va.kwRms),
          tpDb: round1(va.tpDb),
          lra: round1(va.lra),
          noiseFloorDb: round1(va.noiseFloor)
        }
      } : {}),
      ...(ba ? {
        bgm: {
          lufs: round1(ba.kwRms),
          tpDb: round1(ba.tpDb),
          lra: round1(ba.lra)
        }
      } : {})
    };
  }

  let suggestedSummary = null;
  if (va || ba) {
    const out = {};
    if (va && (qcMode === 'voice' || qcMode === 'mix')) {
      const vc = buildVoiceChain(va, settings);
      out.voice = {
        audioGainDb: vc.effectiveSettings.clipGainDb,
        denoisePct: vc.effectiveSettings.denoise.amountPct,
        ratio: vc.effectiveSettings.dynamics.ratio,
        makeUpDb: vc.effectiveSettings.dynamics.makeUpDb,
        ceilingDbtp: vc.effectiveSettings.limiter.ceilingDbtp
      };
    }
    if (ba && (qcMode === 'bgm' || qcMode === 'mix')) {
      const bc = buildBgmChain(ba, settings, va || null);
      out.bgm = {
        dialogueFaderDb: bc.effectiveSettings.fader.dialogueFaderDb,
        overflowAudioGainDb: bc.effectiveSettings.fader.dialogueOverflowDb,
        targetBedLufs: bc.effectiveSettings.fader.targetBedLufs
      };
    }
    if (Object.keys(out).length > 0) suggestedSummary = out;
  }

  const lightLevel = id => qcResult.lights?.find(l => l.id === id)?.level || 'pass';

  return {
    id: String(options.id || makeEntryId()),
    recordedAt: String(options.recordedAt || new Date().toISOString()),
    appVersion: APP_VERSION,
    qcMode,
    sourceLufs,
    targetLufs: round1(qcResult.targetLufs),
    targetTp: round1(qcResult.targetTp),
    sourceMetrics,
    suggestedSummary,
    qcMetrics: {
      lufs: round1(qa.kwRms),
      tpDb: round1(qa.tpDb),
      lra: round1(qa.lra),
      lowMidPct: round1((qa.bands?.lowMid || 0) * 100),
      sibilancePct: round1((qa.bands?.sibilance || 0) * 100),
      noiseFloorDb: round1(qa.noiseFloor),
      vocalOverlapPct: round1((qa.bands?.vocalOverlap || 0) * 100)
    },
    deltas: {
      lufsDiff: round2(qcResult.deltas?.lufsDiff ?? (qa.kwRms - qcResult.targetLufs)),
      tpOverDb: round2(qcResult.deltas?.tpOverDb ?? (qa.tpDb - qcResult.targetTp))
    },
    statuses: {
      overall: qcResult.overall?.level || 'pass',
      peak: lightLevel('peak'),
      loudness: lightLevel('loudness'),
      dynamics: lightLevel('dynamics')
    },
    note: sanitizeNote(note)
  };
}

function isValidEntry(item) {
  return Boolean(
    item
    && typeof item === 'object'
    && typeof item.id === 'string'
    && typeof item.recordedAt === 'string'
    && item.qcMetrics
    && typeof item.qcMetrics.lufs === 'number'
    && item.deltas
    && item.statuses
  );
}

export function loadCalibrationLog(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(CALIBRATION_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidEntry).slice(0, CALIBRATION_LOG_MAX);
  } catch {
    return [];
  }
}

export function saveCalibrationLog(entries, storage = null) {
  const capped = Array.isArray(entries) ? entries.filter(isValidEntry).slice(0, CALIBRATION_LOG_MAX) : [];
  const store = resolveStorage(storage);
  if (!store) return { ok: false, entries: capped };
  try {
    store.setItem(CALIBRATION_LOG_KEY, JSON.stringify(capped));
    return { ok: true, entries: capped };
  } catch {
    return { ok: false, entries: capped };
  }
}

export function appendCalibrationEntry(entry, storage = null) {
  if (!isValidEntry(entry)) {
    return { ok: false, entries: loadCalibrationLog(storage) };
  }
  const existing = loadCalibrationLog(storage);
  const next = [entry, ...existing.filter(item => item.id !== entry.id)].slice(0, CALIBRATION_LOG_MAX);
  const saved = saveCalibrationLog(next, storage);
  return { ok: saved.ok, entries: saved.entries };
}

export function deleteCalibrationEntry(id, storage = null) {
  const existing = loadCalibrationLog(storage);
  const next = existing.filter(item => item.id !== id);
  const saved = saveCalibrationLog(next, storage);
  return saved.entries;
}

export function clearCalibrationLog(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    store.removeItem(CALIBRATION_LOG_KEY);
  } catch {
    try {
      store.setItem(CALIBRATION_LOG_KEY, '[]');
    } catch {
      // Ignore storage failure
    }
  }
  return [];
}

export function computeCalibrationStats(entries = []) {
  const list = Array.isArray(entries) ? entries.filter(isValidEntry) : [];
  const makeBucket = () => ({ count: 0, lufsDiffSum: 0, avgLufsDiff: 0, peakOverCount: 0, passCount: 0 });
  const byMode = {
    mix: makeBucket(),
    voice: makeBucket(),
    bgm: makeBucket()
  };

  let totalLufsDiff = 0;
  let totalPeakOver = 0;

  for (const e of list) {
    const mode = byMode[e.qcMode] ? e.qcMode : 'mix';
    const b = byMode[mode];
    const diff = Number(e.deltas?.lufsDiff) || 0;
    const peakOver = (Number(e.deltas?.tpOverDb) || 0) > 0;
    b.count += 1;
    b.lufsDiffSum += diff;
    if (peakOver) b.peakOverCount += 1;
    if (e.statuses?.overall === 'pass') b.passCount += 1;
    totalLufsDiff += diff;
    if (peakOver) totalPeakOver += 1;
  }

  for (const mode of Object.keys(byMode)) {
    const b = byMode[mode];
    b.avgLufsDiff = b.count > 0 ? round2(b.lufsDiffSum / b.count) : 0;
    delete b.lufsDiffSum;
  }

  return {
    totalCount: list.length,
    readyForCalibration: list.length >= 3,
    avgLufsDiff: list.length > 0 ? round2(totalLufsDiff / list.length) : 0,
    peakOverCount: totalPeakOver,
    byMode
  };
}

export function formatCalibrationMarkdown(entries = []) {
  const list = Array.isArray(entries) ? entries.filter(isValidEntry) : [];
  const stats = computeCalibrationStats(list);
  const fmtSigned = v => `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}`;

  const lines = [
    `## audio-qc-tool 本機去識別化校準紀錄報告`,
    `- 工具版本：v${APP_VERSION}`,
    `- 累積筆數：${stats.totalCount} 筆（建議累積 3–5 筆後用於修正公式）`,
    `- 隱私聲明：嚴格去識別化，僅含純聲學數值，不含任何音檔本體或原始檔名。`,
    '',
    '### 各複檢模式統計摘要',
    '| 模式 | 筆數 | 平均 LUFS 偏差 | 峰值超標次數 | 綠燈 PASS 次數 |',
    '| --- | ---: | ---: | ---: | ---: |'
  ];

  for (const mode of ['mix', 'voice', 'bgm']) {
    const b = stats.byMode[mode];
    lines.push(`| ${QC_MODES[mode].shortLabel} | ${b.count} | ${b.count ? `${fmtSigned(b.avgLufsDiff)} LU` : '—'} | ${b.peakOverCount} | ${b.passCount} |`);
  }

  lines.push('', '### 紀錄明細（最新在前）');
  if (list.length === 0) {
    lines.push('（尚無校準紀錄）');
  } else {
    lines.push('| 紀錄時間 | 模式 | 原始輸入 LUFS | 目標 (LUFS / dBTP) | 實測 (LUFS / dBTP / LRA) | LUFS 偏差 | 峰值超標 | 燈號 | 建議關鍵設定摘要 | 備註 |');
    lines.push('| --- | --- | ---: | --- | --- | ---: | ---: | --- | --- | --- |');
    for (const e of list) {
      const rawSrc = (typeof e.sourceLufs === 'number' && Number.isFinite(e.sourceLufs))
        ? e.sourceLufs
        : (e.sourceMetrics?.lufs ?? e.sourceMetrics?.voice?.lufs ?? null);
      const srcStr = (typeof rawSrc === 'number' && Number.isFinite(rawSrc)) ? `${rawSrc.toFixed(1)} LUFS` : '—';
      const targetStr = `${Number(e.targetLufs).toFixed(1)} / ${Number(e.targetTp).toFixed(1)}`;
      const measuredStr = `${Number(e.qcMetrics.lufs).toFixed(1)} / ${Number(e.qcMetrics.tpDb).toFixed(1)} / ${Number(e.qcMetrics.lra).toFixed(1)} LU`;
      const overVal = Number(e.deltas.tpOverDb) || 0;
      const overStr = overVal > 0 ? `+${overVal.toFixed(2)} dB` : '0.00 dB';
      const sugParts = [];
      if (e.suggestedSummary?.voice) {
        const v = e.suggestedSummary.voice;
        sugParts.push(`V:Gain ${v.audioGainDb >= 0 ? '+' : ''}${v.audioGainDb}/Ratio ${v.ratio}:1/Cap ${v.ceilingDbtp}`);
      }
      if (e.suggestedSummary?.bgm) {
        const b = e.suggestedSummary.bgm;
        sugParts.push(`B:Fader ${b.dialogueFaderDb >= 0 ? '+' : ''}${b.dialogueFaderDb}`);
      }
      const sugStr = sugParts.join(' ; ') || '未記錄來源原音';
      lines.push(
        `| ${escapeMdCell(e.recordedAt)} | ${escapeMdCell(e.qcMode)} | ${srcStr} | ${targetStr} | ${measuredStr} | ${fmtSigned(e.deltas.lufsDiff)} dB | ${overStr} | ${escapeMdCell(e.statuses.overall.toUpperCase())} | ${escapeMdCell(sugStr)} | ${escapeMdCell(e.note || '—')} |`
      );
    }
  }

  return lines.join('\n');
}

export function serializeCalibrationJson(entries = []) {
  const list = Array.isArray(entries) ? entries.filter(isValidEntry) : [];
  const stats = computeCalibrationStats(list);
  return JSON.stringify({
    schemaVersion: 1,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    anonymized: true,
    note: 'Strictly anonymized acoustic calibration metrics; zero filenames or audio binaries stored.',
    stats,
    entries: list
  }, null, 2);
}
