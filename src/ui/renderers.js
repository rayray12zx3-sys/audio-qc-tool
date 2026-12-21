import {
  BGM_CHAIN_ORDER,
  CALIBRATION_LOG_MAX,
  DEFAULT_PLATFORM_KEY,
  DISPLAY_BANDS,
  PLATFORM_PRESETS,
  QC_MODES,
  THRESHOLDS,
  VOICE_CHAIN_ORDER,
  clamp
} from '../config.js';
import { getEffectiveTp, monoDerivedReliable, peakToLoudness } from '../rules/engine.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function kwFlag(v, targetLufs) {
  const diff = Math.abs(v - targetLufs);
  return diff <= THRESHOLDS.targetToleranceDb ? 'fg' : diff > THRESHOLDS.loudnessSevereDiffDb ? 'fb' : 'fw';
}

function kwNote(v, platform) {
  const tgt = platform.targetLufs;
  if (Math.abs(v - tgt) <= THRESHOLDS.targetToleranceDb) return `接近 ${platform.label} 目標（${tgt} LUFS）`;
  if (v < tgt) return `低於目標 ${(tgt - v).toFixed(1)} dB`;
  return `高於目標 ${(v - tgt).toFixed(1)} dB`;
}

function metricCell(label, value, note, flag = '') {
  return `<div class="mc ${flag}">
    <div class="ml">${escapeHtml(label)}</div>
    <div class="mv">${escapeHtml(value)}</div>
    ${note ? `<div class="mn">${escapeHtml(note)}</div>` : ''}
  </div>`;
}

export function renderChain(container, flags, trackId) {
  if (!container) return;
  const order = trackId === 'voice' ? VOICE_CHAIN_ORDER : BGM_CHAIN_ORDER;
  container.innerHTML = order.map((node, idx) => {
    const active = Boolean(flags && flags[node.id]);
    const labelHtml = `<span class="chain-slot">${escapeHtml(node.slot)}</span><span>${escapeHtml(node.label)}</span>`;
    const item = active
      ? `<button type="button" class="chain-node active" data-fx="${escapeHtml(node.id)}" data-tr="${escapeHtml(trackId)}">${labelHtml}</button>`
      : `<span class="chain-node" aria-disabled="true">${labelHtml}</span>`;
    return item + (idx < order.length - 1 ? '<span class="chain-arr" aria-hidden="true">→</span>' : '');
  }).join('');
}

export function renderTrackSummary(container, report) {
  if (!container || !report?.ready) return;
  const statusClass = report.status === '有風險' ? 'sev-bad' : report.status === '可改善' ? 'sev-warn' : 'sev-good';
  container.innerHTML = `
    <div class="summary-top">
      <div class="summary-headline">
        <span class="status-text ${statusClass}">${escapeHtml(report.status)}</span>
        <span class="sep" aria-hidden="true">·</span>
        <span class="summary-file">${escapeHtml(report.filename)}</span>
      </div>
      <div class="summary-meta">
        <span>主要診斷：${escapeHtml(report.issues.slice(0, 3).join('、') || '未發現明顯問題')}</span>
        <span class="sep" aria-hidden="true">·</span>
        <span>PR 軌道順序：${escapeHtml(report.priority)}</span>
      </div>
      ${report.channelCaveat ? `<div class="summary-caveat">注意：${escapeHtml(report.channelCaveat)}</div>` : ''}
      ${report.segmentSpreadWarning ? `<div class="summary-warn-banner" role="alert"><strong>分段調音警告：</strong>${escapeHtml(report.segmentSpreadWarning)}</div>` : ''}
    </div>
    <div class="summary-grid">
      ${report.measurements.map(m => `
        <div class="summary-stat">
          <div class="summary-k">${escapeHtml(m.kind)} · ${escapeHtml(m.name)}</div>
          <div class="summary-v">${escapeHtml(m.value)}</div>
        </div>
      `).join('')}
    </div>`;
}

export function renderMetrics(container, a, settings) {
  if (!container) return;
  const platform = settings.platform || PLATFORM_PRESETS[DEFAULT_PLATFORM_KEY];
  const effTp = getEffectiveTp(platform, settings.outFmt);
  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false;
  const pf = a.smpPkDb >= THRESHOLDS.nearFullScaleDb ? 'fb' : a.tpDb > effTp ? 'fw' : 'fg';

  const cards = [
    metricCell('取樣率 / 聲道', `${a.sr} Hz / ${a.ch}ch`, `時長 ${a.dur.toFixed(1)} 秒`),
    metricCell('Estimated Integrated Loudness', `${a.kwRms.toFixed(1)} LUFS`, kwNote(a.kwRms, platform), kwFlag(a.kwRms, platform.targetLufs)),
    metricCell('Sample Peak', `${a.smpPkDb.toFixed(1)} dBFS`, `接近滿刻度樣本 ${a.nearPeakCount}`, pf),
    metricCell('Estimated True Peak (4x)', `${a.tpDb.toFixed(1)} dBTP`, a.tpDb > effTp ? `超過上限 ${effTp.toFixed(1)} dBTP` : `符合上限 ${effTp.toFixed(1)} dBTP`, pf),
    metricCell(
      'Estimated Noise Floor',
      `${a.noiseFloor.toFixed(1)} dBFS`,
      !monoSafe ? '負相關低信心，略過降噪' : !noiseReliable ? '缺純靜音段，低信心（已避過度降噪）' : `基準 ${THRESHOLDS.noiseBaseDbfs} dBFS`,
      (!monoSafe || !noiseReliable) ? 'fw' : (a.noiseFloor > THRESHOLDS.noiseBaseDbfs ? 'fw' : 'fg')
    ),
    metricCell(
      'SNR 訊噪比',
      `${a.snr.toFixed(1)} dB`,
      !monoSafe ? '負相關低信心' : !noiseReliable ? '缺純靜音段，僅供參考' : (a.snr < THRESHOLDS.snrLowDb ? '偏低，留意底噪' : '正常範圍'),
      (!monoSafe || !noiseReliable || a.snr < THRESHOLDS.snrLowDb) ? 'fw' : 'fg'
    ),
    metricCell(
      'Peak-to-Loudness (PLR-like)',
      `${peakToLoudness(a).toFixed(1)} dB`,
      peakToLoudness(a) > THRESHOLDS.plrThresholdDb ? '動態落差偏大，建議壓縮' : '動態範圍適中',
      peakToLoudness(a) > THRESHOLDS.plrThresholdDb ? 'fw' : 'fg'
    ),
    metricCell(
      'Loudness Range (LRA)',
      `${a.lra.toFixed(1)} LU`,
      'EBU Tech 3342（3s 門控第 95–10 百分位）',
      ''
    ),
    metricCell(
      'DC Offset',
      a.dcOffset.toFixed(4),
      Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetLight ? '建議於 AU 校正或以 HP 濾除' : '正常',
      Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetLight ? 'fw' : 'fg'
    ),
    metricCell(
      '靜音段比例',
      `${(a.silentRatio * 100).toFixed(1)}%`,
      monoSafe ? `中位與谷底差 ${(a.pauseSeparationDb ?? 0).toFixed(1)} dB` : '負相關低信心',
      monoSafe ? '' : 'fw'
    ),
    metricCell(
      '零交叉率 (ZCR)',
      `${Math.round(a.zcr).toLocaleString()}/s`,
      monoSafe ? (a.zcr > THRESHOLDS.zcrHighPerSec ? '偏高，留意高頻雜訊' : '正常語音範圍') : '負相關低信心',
      monoSafe ? (a.zcr > THRESHOLDS.zcrHighPerSec ? 'fw' : 'fg') : 'fw'
    ),
    metricCell(
      '頻譜平坦度 SFM (8–16k)',
      (a.sfm8k ?? 0).toFixed(2),
      monoSafe ? (a.sfm8k <= THRESHOLDS.sfmAirMax ? '諧波結構，空氣感候選' : '偏白噪，阻斷空氣感') : '負相關低信心',
      monoSafe ? (a.sfm8k <= THRESHOLDS.sfmAirMax ? 'fg' : 'fw') : 'fw'
    ),
    metricCell(
      '齒音瞬態峰值 P_Sib',
      `${(a.pSib ?? 0).toFixed(1)} dBFS`,
      monoSafe ? (a.pSib <= THRESHOLDS.pSibAirThresholdDbfs ? '正常範圍' : '過高，阻斷空氣感') : '負相關低信心',
      monoSafe ? (a.pSib <= THRESHOLDS.pSibAirThresholdDbfs ? 'fg' : 'fw') : 'fw'
    )
  ];

  if (a.stereo) {
    cards.push(
      metricCell('立體聲相關係數', a.stereo.corr.toFixed(2), a.stereo.corr < 0 ? '相位可能抵消' : '相位正常', a.stereo.corr < 0 ? 'fb' : 'fg'),
      metricCell('聲像寬度指標', a.stereo.width.toFixed(2), a.stereo.corr < 0 ? '負相關所致，屬相位風險' : '0=單聲道 · 1=極寬', a.stereo.corr < 0 ? 'fw' : '')
    );
  }
  if (a.channelCaveat) {
    cards.push(metricCell('多聲道量測注意', `${a.ch} 聲道等權合計`, a.channelCaveat, 'fw'));
  }

  container.innerHTML = cards.join('');
}

export function renderSpectrum(container, specRatio) {
  if (!container || !specRatio) return;
  const maxR = Math.max(...DISPLAY_BANDS.map(b => specRatio[b.index] || 0), 1e-6);
  container.innerHTML = DISPLAY_BANDS.map(b => {
    const raw = specRatio[b.index] || 0;
    const pct = clamp((raw / maxR) * 100, 0, 100);
    return `<div class="sr">
      <div class="sl">${escapeHtml(b.label)}</div>
      <div class="st"><div class="sf" style="width:${pct.toFixed(1)}%;background:${b.color};"></div></div>
      <div class="sp">${(raw * 100).toFixed(2)}%</div>
    </div>`;
  }).join('');
}

export function renderDiags(container, diags) {
  if (!container) return;
  container.innerHTML = diags.map(d => {
    const lvlLabel = d.lvl === 'severe' ? '嚴重' : d.lvl === 'mid' ? '中等' : '參考';
    const lvlCls = d.lvl === 'severe' ? 'sev-bad' : d.lvl === 'mid' ? 'sev-warn' : 'sev-good';
    return `<div class="diag">
      <div class="dhead">
        <span class="status-text ${lvlCls}">${lvlLabel}</span>
        <span class="sep" aria-hidden="true">·</span>
        <span>${escapeHtml(d.title)}</span>
      </div>
      <div class="ddesc">${escapeHtml(d.desc)}</div>
    </div>`;
  }).join('');
}

export function renderFxList(container, effects, scope) {
  if (!container) return;
  container.innerHTML = effects.map(f => {
    if (!f.enabled) {
      return `
        <article class="fxcard fxcard-skipped" id="fx-${escapeHtml(scope)}-${escapeHtml(f.id)}">
          <div class="fx-skip-row">
            <span class="fx-slot-tag muted">${escapeHtml(f.slot || '')}</span>
            <span class="fx-skip-name">${escapeHtml(f.name)}</span>
            <span class="status-text sev-muted">${escapeHtml(f.status)}</span>
            <span class="sep" aria-hidden="true">·</span>
            <span class="fx-skip-reason">${escapeHtml(f.skipReason || f.why)}</span>
          </div>
        </article>`;
    }

    const rows = (f.params || []).map(p => `
      <tr>
        <td>${escapeHtml(p.name)}</td>
        <td class="num-cell">${escapeHtml(p.value)}</td>
        <td class="zh">${escapeHtml(p.note)}</td>
      </tr>
    `).join('');

    const stepsHtml = (f.steps && f.steps.length)
      ? `<ol class="steps">${f.steps.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
      : '';

    return `
      <article class="fxcard" id="fx-${escapeHtml(scope)}-${escapeHtml(f.id)}">
        <div class="fxhead">
          <div class="fxtitle-group">
            <div class="fx-title-line">
              ${f.slot ? `<span class="fx-slot-tag">${escapeHtml(f.slot)}</span>` : ''}
              <span class="fxname">${escapeHtml(f.name)}</span>
            </div>
            <div class="fxwhy"><strong>原因：</strong>${escapeHtml(f.why)}</div>
          </div>
          <div class="fxhead-right">
            <span class="fxmeta-inline">
              <span class="status-text sev-good">${escapeHtml(f.status)}</span>
              <span class="sep" aria-hidden="true">·</span>
              <span>信心 ${escapeHtml(f.confidence)}</span>
            </span>
            <button type="button" class="btn-ghost-sm btn-copy-fx" data-scope="${escapeHtml(scope)}" data-fx="${escapeHtml(f.id)}">複製此效果</button>
          </div>
        </div>
        <div class="fxbody">
          ${f.warning ? `<div class="fx-warning" role="note"><strong>保守提醒：</strong>${escapeHtml(f.warning)}</div>` : ''}
          <table class="p">
            <thead><tr><th>PR 參數項目</th><th>建議設定值</th><th>調整原因（為什麼是這個數值）</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          ${stepsHtml}
        </div>
      </article>`;
  }).join('');
}

export function renderEssentialSoundSection(elements, va, ba, duckPlan) {
  const pb = db => clamp(((db + 60) / 60) * 100, 0, 100);
  elements.mixBars.innerHTML = `
    <div class="mbr">
      <div class="mbl">步驟 1 人聲目標</div>
      <div class="mbt"><div class="mbf" style="width:${pb(duckPlan.voiceRefLufs)}%;background:var(--voice);"></div></div>
      <div class="mbv">${duckPlan.voiceRefLufs.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">BGM 原曲實測</div>
      <div class="mbt"><div class="mbf" style="width:${pb(ba.kwRms)}%;background:var(--bgm);"></div></div>
      <div class="mbv">${ba.kwRms.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">無對白基準（選用）</div>
      <div class="mbt"><div class="mbf" style="width:${pb(duckPlan.targetBgmNoSpeech)}%;background:var(--accent);"></div></div>
      <div class="mbv">${duckPlan.targetBgmNoSpeech.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">Ducking 避讓後</div>
      <div class="mbt"><div class="mbf" style="width:${pb(duckPlan.duckedBgmLufs)}%;background:var(--warn);"></div></div>
      <div class="mbv">${duckPlan.duckedBgmLufs.toFixed(1)} LUFS</div>
    </div>`;

  const crossNote = duckPlan.crossTrack && (duckPlan.crossTrack.hasLowMidClash || duckPlan.crossTrack.hasVocalCoreClash)
    ? `<div class="mix-subnote">雙軌頻譜提醒：BGM 與人聲在 ${[
        duckPlan.crossTrack.hasLowMidClash ? `${duckPlan.crossTrack.lowMidPeakFc}Hz` : null,
        duckPlan.crossTrack.hasVocalCoreClash ? `${duckPlan.crossTrack.vocalCorePeakFc}Hz` : null
      ].filter(Boolean).join('、')} 能量重疊，建議優先保留 Track 2 Slot 1 Parametric EQ 避讓。</div>`
    : '';

  elements.mixNote.innerHTML = `<div class="mixnote">
    步驟 1 人聲目標 <b>${duckPlan.voiceRefLufs.toFixed(1)} LUFS</b> · BGM 原曲 <b>${ba.kwRms.toFixed(1)} LUFS</b> · 類型 <b>${escapeHtml(duckPlan.dm.label)}</b><br>
    若改用 Essential Sound 自動閃避，請先把 Track 2 Fader 歸回 <b>0.0 dB</b>，再將 BGM Clip Gain 設為 <b>${duckPlan.bgmBaseGainDb >= 0 ? '+' : ''}${duckPlan.bgmBaseGainDb.toFixed(1)} dB</b> 並套用 Duck Amount <b>${duckPlan.duckAmountDb} dB</b>。
    ${crossNote}
  </div>`;

  renderFxList(elements.mixFxList, duckPlan.effects, 'mix');
}

export const renderMixSection = renderEssentialSoundSection;

export function renderDeliveryQc(elements, qcResult, qcFilename = '') {
  if (!elements || !qcResult) return;
  const {
    verdictEl,
    lightsEl,
    remediationEl,
    compareTitleEl,
    compareHintEl,
    compareWrapEl,
    alignSummaryEl,
    compareTableEl
  } = elements;
  const overall = qcResult.overall;

  if (verdictEl) {
    const targetDesc = qcResult.qcMode === 'bgm'
      ? `有對白墊底目標 ${qcResult.targetLufs.toFixed(1)} LUFS（主目標 ${qcResult.programTargetLufs} ${qcResult.bgmDuckOffsetDb} dB）／ 峰值上限 ${qcResult.targetTp.toFixed(1)} dBTP`
      : `目標 ${qcResult.targetLufs} LUFS ／ 峰值上限 ${qcResult.targetTp.toFixed(1)} dBTP`;
    verdictEl.className = `qc-verdict is-${overall.level}`;
    verdictEl.innerHTML = `
      <div class="qc-verdict-main">
        <span class="qc-light-dot is-${escapeHtml(overall.level)}" aria-hidden="true"></span>
        <span class="qc-verdict-label">${escapeHtml(overall.label)}</span>
        ${qcFilename ? `<span class="sep" aria-hidden="true">·</span><span class="summary-file">${escapeHtml(qcFilename)}</span>` : ''}
      </div>
      <div class="qc-verdict-sub">複檢模式：<b>${escapeHtml(qcResult.qcModeLabel)}</b> · ${escapeHtml(qcResult.targetLabel)}（${escapeHtml(targetDesc)}）</div>`;
  }

  if (lightsEl) {
    lightsEl.innerHTML = (qcResult.lights || []).map(light => `
      <article class="qc-light-card is-${escapeHtml(light.level)}">
        <div class="qc-light-head">
          <div class="qc-light-title">
            <span class="qc-light-dot is-${escapeHtml(light.level)}" aria-hidden="true"></span>
            <span>${escapeHtml(light.title)}</span>
          </div>
          <span class="qc-light-badge is-${escapeHtml(light.level)}">${escapeHtml(light.badge)}</span>
        </div>
        <div class="qc-light-val">${escapeHtml(light.valueText)}</div>
        <div class="qc-light-detail">${escapeHtml(light.detail)}</div>
      </article>
    `).join('');
  }

  if (remediationEl) {
    const rem = qcResult.remediation;
    if (!rem || rem.allPass || !rem.items?.length) {
      remediationEl.innerHTML = `<div class="qc-remedy-pass" role="status"><strong>PR 即時補救建議：</strong>${escapeHtml(rem?.summary || '已達交片標準，無需額外補救')}</div>`;
    } else {
      const cardsHtml = rem.items.map(item => {
        const paramRows = (item.params || []).map(p => `
          <tr>
            <td class="p-name">${escapeHtml(p.name)}</td>
            <td class="p-val">${escapeHtml(p.value)}</td>
            <td class="p-note">${escapeHtml(p.note)}</td>
          </tr>`).join('');
        return `
          <article class="qc-remedy-card is-${escapeHtml(item.severity)}">
            <div class="qc-remedy-card-head">
              <div class="qc-remedy-title">${escapeHtml(item.effectName)}</div>
              <span class="qc-remedy-target">${escapeHtml(item.target)}</span>
            </div>
            <div class="qc-remedy-why"><strong>原因：</strong>${escapeHtml(item.why)}</div>
            ${item.tip ? `<div class="qc-remedy-tip"><strong>提醒：</strong>${escapeHtml(item.tip)}</div>` : ''}
            <table class="p">
              <thead><tr><th>PR 補救調整項目</th><th>建議微調值</th><th>白話原因</th></tr></thead>
              <tbody>${paramRows}</tbody>
            </table>
          </article>`;
      }).join('');
      remediationEl.innerHTML = `
        <div class="qc-remedy-head">${escapeHtml(rem.summary)}</div>
        <div class="qc-remedy-list">${cardsHtml}</div>`;
    }
  }

  if (compareTitleEl && qcResult.compareHeading) {
    compareTitleEl.textContent = qcResult.compareHeading;
  }
  if (compareHintEl && qcResult.compareMissingHint) {
    compareHintEl.textContent = qcResult.compareMissingHint;
  }

  if (qcResult.comparison) {
    if (compareHintEl) compareHintEl.hidden = true;
    if (compareWrapEl) compareWrapEl.hidden = false;
    if (alignSummaryEl) alignSummaryEl.textContent = qcResult.comparison.alignmentSummary;
    if (compareTableEl) {
      const rowsHtml = qcResult.comparison.rows.map(row => {
        const cls = row.statusLevel === 'pass' ? 'sev-good' : row.statusLevel === 'warn' ? 'sev-warn' : row.statusLevel === 'fail' ? 'sev-bad' : 'sev-muted';
        return `
          <tr>
            <td>${escapeHtml(row.metric)}</td>
            <td class="num-cell">${escapeHtml(row.before)}</td>
            <td class="num-cell">${escapeHtml(row.after)}</td>
            <td class="num-cell">${escapeHtml(row.delta)}</td>
            <td><span class="status-text ${cls}">${escapeHtml(row.status)}</span></td>
          </tr>`;
      }).join('');
      compareTableEl.innerHTML = `
        <table class="qc-compare-table">
          <thead>
            <tr>
              <th>指標項目</th>
              <th>${escapeHtml(qcResult.comparison.beforeLabel || '改前')}</th>
              <th>${escapeHtml(qcResult.comparison.afterLabel || '改後')}</th>
              <th>變化量</th>
              <th>對帳判定</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>`;
    }
  } else {
    if (compareHintEl) compareHintEl.hidden = false;
    if (compareWrapEl) compareWrapEl.hidden = true;
  }
}

export function renderCalibrationLog(elements, entries = [], stats = null) {
  if (!elements) return;
  const { statsEl, listEl, copyMdBtn, exportJsonBtn, clearBtn } = elements;
  const list = Array.isArray(entries) ? entries : [];
  const hasEntries = list.length > 0;

  if (copyMdBtn) copyMdBtn.disabled = !hasEntries;
  if (exportJsonBtn) exportJsonBtn.disabled = !hasEntries;
  if (clearBtn) clearBtn.disabled = !hasEntries;

  if (statsEl && stats) {
    const fmtDiff = (v, count) => count > 0 ? `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)} LU` : '—';
    const readyHint = stats.readyForCalibration
      ? '已累積 ≥ 3 筆，可複製 Markdown 報告進行公式校準'
      : '累積 3–5 筆後即可匯出校正公式（去識別化）';
    const modeCards = ['mix', 'voice', 'bgm'].map(mode => {
      const b = stats.byMode[mode];
      return `
        <div class="cal-stat-card">
          <div class="cal-stat-lbl">${escapeHtml(QC_MODES[mode].shortLabel)}</div>
          <div class="cal-stat-val">${b.count} 筆 · ${escapeHtml(fmtDiff(b.avgLufsDiff, b.count))}</div>
          <div class="cal-stat-sub">峰值超標 ${b.peakOverCount} 次 · 綠燈 ${b.passCount} 次</div>
        </div>`;
    }).join('');

    statsEl.innerHTML = `
      <div class="cal-stat-card">
        <div class="cal-stat-lbl">累積紀錄（本機保留最近 ${CALIBRATION_LOG_MAX} 筆）</div>
        <div class="cal-stat-val">${stats.totalCount} 筆 · 超標 ${stats.peakOverCount} 次</div>
        <div class="cal-stat-sub">${escapeHtml(readyHint)}</div>
      </div>
      ${modeCards}`;
  }

  if (listEl) {
    if (!hasEntries) {
      listEl.innerHTML = '<div class="cal-empty">尚無本機校準紀錄；完成步驟 3 複檢後點擊「記錄此次複檢結果」，即會以去識別化純數值記錄於本機。</div>';
    } else {
      const badgeLabel = level => level === 'pass' ? '綠燈 PASS' : level === 'warn' ? '黃燈警戒' : '紅燈 FAIL';
      const badgeCls = level => level === 'pass' ? 'sev-good' : level === 'warn' ? 'sev-warn' : 'sev-bad';
      const rowsHtml = list.map(e => {
        const ts = String(e.recordedAt || '').replace('T', ' ').slice(0, 16);
        const diff = Number(e.deltas?.lufsDiff) || 0;
        const tpOver = Number(e.deltas?.tpOverDb) || 0;
        const diffStr = `${diff >= 0 ? '+' : ''}${diff.toFixed(1)} dB`;
        const rawSourceLufs = (typeof e.sourceLufs === 'number' && Number.isFinite(e.sourceLufs))
          ? e.sourceLufs
          : (e.sourceMetrics?.lufs ?? e.sourceMetrics?.voice?.lufs ?? null);
        const srcStr = (typeof rawSourceLufs === 'number' && Number.isFinite(rawSourceLufs))
          ? `${rawSourceLufs.toFixed(1)} LUFS`
          : '—';
        const measuredStr = `${Number(e.qcMetrics.lufs).toFixed(1)} / ${Number(e.qcMetrics.tpDb).toFixed(1)} / ${Number(e.qcMetrics.lra).toFixed(1)}`;
        const targetStr = `${Number(e.targetLufs).toFixed(1)} / ${Number(e.targetTp).toFixed(1)}`;
        return `
          <tr>
            <td class="num-cell">${escapeHtml(ts)}</td>
            <td><code>${escapeHtml(e.qcMode)}</code></td>
            <td class="num-cell">${escapeHtml(srcStr)}</td>
            <td class="num-cell">${escapeHtml(targetStr)}</td>
            <td class="num-cell">${escapeHtml(measuredStr)}</td>
            <td class="num-cell">${escapeHtml(diffStr)}${tpOver > 0 ? `（TP +${tpOver.toFixed(2)}）` : ''}</td>
            <td><span class="status-text ${badgeCls(e.statuses?.overall)}">${escapeHtml(badgeLabel(e.statuses?.overall))}</span></td>
            <td>${escapeHtml(e.note || '—')}</td>
            <td><button type="button" class="btn-ghost-sm btn-cal-del" data-cal-id="${escapeHtml(e.id)}">刪除</button></td>
          </tr>`;
      }).join('');
      listEl.innerHTML = `
        <div class="cal-table-wrap">
          <table class="cal-table">
            <thead>
              <tr>
                <th>紀錄時間</th>
                <th>模式</th>
                <th>原始輸入</th>
                <th>目標 (LUFS/TP)</th>
                <th>實測 (LUFS/TP/LRA)</th>
                <th>偏差</th>
                <th>燈號</th>
                <th>備註</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>`;
    }
  }
}
