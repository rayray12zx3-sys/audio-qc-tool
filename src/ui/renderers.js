import {
  BGM_CHAIN_ORDER,
  DISPLAY_BANDS,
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
    const item = active
      ? `<button type="button" class="chain-node active" data-fx="${node.id}" data-tr="${trackId}">${escapeHtml(node.label)}</button>`
      : `<span class="chain-node" aria-disabled="true">${escapeHtml(node.label)}</span>`;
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
        <span>處理順序：${escapeHtml(report.priority)}</span>
      </div>
      ${report.channelCaveat ? `<div class="summary-caveat">注意：${escapeHtml(report.channelCaveat)}</div>` : ''}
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

export function renderExportVerification(container, beforeAnalysis, lastExport, targetLufs, effTp) {
  if (!container) return;
  if (!lastExport || !lastExport.afterStats) {
    container.hidden = true;
    container.innerHTML = '';
    return;
  }
  const af = lastExport.afterStats;
  const hasTarget = Number.isFinite(targetLufs);
  const lufsDiff = hasTarget ? Math.abs(af.kwRms - targetLufs) : 0;
  const peakOk = af.tpDb <= effTp + 0.05;
  const modeMeta = lastExport.modeLabel
    ? `<span class="sep" aria-hidden="true">·</span><span>${escapeHtml(lastExport.modeLabel)}</span>`
    : '';
  container.hidden = false;
  container.innerHTML = `
    <div class="verify-head">
      <span class="status-text ${peakOk ? 'sev-good' : 'sev-warn'}">已獨立輸出並完成實測驗證</span>
      <span class="sep" aria-hidden="true">·</span>
      <span class="verify-file">${escapeHtml(lastExport.filename)}</span>
      <span class="sep" aria-hidden="true">·</span>
      <span>${escapeHtml(String(lastExport.bitDepth || 24))}-bit PCM WAV</span>
      ${modeMeta}
    </div>
    <div class="verify-grid">
      <div class="verify-item">
        <div class="summary-k">響度變化（前 → 後）</div>
        <div class="summary-v">${beforeAnalysis ? `${beforeAnalysis.kwRms.toFixed(1)} → ` : ''}${af.kwRms.toFixed(1)} LUFS</div>
        <div class="mn">${hasTarget ? (lufsDiff <= 1.2 ? `貼近目標 ${targetLufs.toFixed(1)} LUFS` : `與目標差 ${lufsDiff.toFixed(1)} LU`) : '保留原曲動態（未強制對齊 LUFS）'}</div>
      </div>
      <div class="verify-item">
        <div class="summary-k">Estimated True Peak（前 → 後）</div>
        <div class="summary-v">${beforeAnalysis ? `${beforeAnalysis.tpDb.toFixed(1)} → ` : ''}${af.tpDb.toFixed(1)} dBTP</div>
        <div class="mn">${peakOk ? `安全符合 ≤ ${effTp} dBTP` : `略高於 ${effTp} dBTP，請複核`}</div>
      </div>
      <div class="verify-item">
        <div class="summary-k">輸出 Sample Peak / PLR</div>
        <div class="summary-v">${af.smpPkDb.toFixed(1)} dBFS / ${af.peakToLoudness.toFixed(1)} dB</div>
        <div class="mn">接近滿刻度樣本 ${af.nearPeakCount}</div>
      </div>
    </div>`;
}

export function renderMetrics(container, a, settings) {
  if (!container) return;
  const platform = settings.platform;
  const effTp = getEffectiveTp(platform, settings.outFmt);
  const monoSafe = monoDerivedReliable(a);
  const noiseReliable = a.noiseFloorReliable !== false;
  const pf = a.smpPkDb >= THRESHOLDS.nearFullScaleDb ? 'fb' : a.tpDb > effTp ? 'fw' : 'fg';

  const cards = [
    metricCell('取樣率 / 聲道', `${a.sr} Hz / ${a.ch}ch`, `時長 ${a.dur.toFixed(1)} 秒`),
    metricCell('Estimated Integrated Loudness', `${a.kwRms.toFixed(1)} LUFS`, kwNote(a.kwRms, platform), kwFlag(a.kwRms, platform.targetLufs)),
    metricCell('Sample Peak', `${a.smpPkDb.toFixed(1)} dBFS`, `接近滿刻度樣本 ${a.nearPeakCount}`, pf),
    metricCell('Estimated True Peak (4x)', `${a.tpDb.toFixed(1)} dBTP`, a.tpDb > effTp ? `超過上限 ${effTp} dBTP` : `符合上限 ${effTp} dBTP`, pf),
    metricCell(
      'Estimated Noise Floor',
      `${a.noiseFloor.toFixed(1)} dBFS`,
      !monoSafe ? '負相關低信心，停用降噪建議' : !noiseReliable ? '缺純靜音段，低信心（已避過度降噪）' : `基準 ${THRESHOLDS.noiseBaseDbfs} dBFS`,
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
      'RMS Range (LRA-like)',
      `${a.lra.toFixed(1)} dB`,
      monoSafe ? '50ms RMS 第 95–10 百分位差' : '負相關低信心',
      monoSafe ? '' : 'fw'
    ),
    metricCell(
      'DC Offset',
      a.dcOffset.toFixed(4),
      Math.abs(a.dcOffset) > THRESHOLDS.dcOffsetLight ? '匯出時自動校正' : '正常',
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
    const statusCls = f.enabled ? 'sev-good' : 'sev-muted';
    const controlsHtml = (f.controls && f.controls.length > 0)
      ? `<div class="fx-controls">
          ${f.controls.map(ctrl => `
            <label class="fx-slider-row">
              <span class="fx-slider-lbl">${escapeHtml(ctrl.label)}</span>
              <input
                type="range"
                class="fx-range"
                data-scope="${escapeHtml(scope)}"
                data-fx="${escapeHtml(f.id)}"
                data-key="${escapeHtml(ctrl.key)}"
                min="${ctrl.min}"
                max="${ctrl.max}"
                step="${ctrl.step}"
                value="${ctrl.value}"
                ${!f.enabled && scope !== 'mix' ? 'disabled' : ''}
              >
              <span class="fx-slider-val">${escapeHtml(formatControlValue(ctrl))}</span>
            </label>
          `).join('')}
        </div>`
      : '';

    const rows = (f.params || []).map(p => `
      <tr>
        <td>${escapeHtml(p.name)}</td>
        <td class="num-cell">${escapeHtml(p.value)}</td>
        <td class="zh">${escapeHtml(p.note)}</td>
      </tr>
    `).join('');

    const toggleHtml = scope !== 'mix'
      ? `<label class="fx-toggle">
          <input type="checkbox" class="fx-enable-cb" data-scope="${escapeHtml(scope)}" data-fx="${escapeHtml(f.id)}" ${f.enabled ? 'checked' : ''}>
          <span>${f.enabled ? '已啟用' : '已略過'}</span>
        </label>`
      : '';

    return `
      <article class="fxcard ${f.enabled ? '' : 'disabled'}" id="fx-${escapeHtml(scope)}-${escapeHtml(f.id)}">
        <div class="fxhead">
          <div class="fxtitle-group">
            ${f.stepLabel ? `<div class="fxstep">${escapeHtml(f.stepLabel)}</div>` : ''}
            <div class="fxname">${escapeHtml(f.name)}</div>
            <div class="fxwhy">${escapeHtml(f.why)}</div>
          </div>
          <div class="fxhead-right">
            <span class="fxmeta-inline">
              <span class="status-text ${statusCls}">${escapeHtml(f.status)}</span>
              <span class="sep" aria-hidden="true">·</span>
              <span>信心 ${escapeHtml(f.confidence)}</span>
            </span>
            ${toggleHtml}
          </div>
        </div>
        <div class="fxbody">
          ${controlsHtml}
          <details class="fx-details" ${f.enabled ? 'open' : ''}>
            <summary>PR / AU 參數對照表與操作步驟</summary>
            <table class="p">
              <thead><tr><th>參數項目</th><th>建議值</th><th>說明</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
            ${f.note ? `<div class="fxnote">${escapeHtml(f.note)}</div>` : ''}
            <ol class="steps">${(f.steps || []).map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
          </details>
        </div>
      </article>`;
  }).join('');
}

export function formatControlValue(ctrl) {
  const v = Number(ctrl.value);
  const formatted = Number.isInteger(ctrl.step) ? String(Math.round(v)) : v.toFixed(1);
  if (ctrl.unit === 'dB' && v > 0) return `+${formatted} dB`;
  if (ctrl.unit === ':1') return `${formatted}:1`;
  if (ctrl.unit === 'Q') return `Q ${formatted}`;
  return `${formatted} ${ctrl.unit}`.trim();
}

export function renderMixSection(elements, va, ba, mixPlan) {
  const pb = db => clamp(((db + 60) / 60) * 100, 0, 100);
  elements.mixBars.innerHTML = `
    <div class="mbr">
      <div class="mbl">${mixPlan.alignMode === 'target' ? '人聲調音目標' : '人聲原始響度'}</div>
      <div class="mbt"><div class="mbf" style="width:${pb(mixPlan.voiceRefLufs)}%;background:var(--voice);"></div></div>
      <div class="mbv">${mixPlan.voiceRefLufs.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">BGM 匯出檔（${escapeHtml(mixPlan.bgmModeMeta.short)}）</div>
      <div class="mbt"><div class="mbf" style="width:${pb(mixPlan.exportedBgmLufs)}%;background:var(--bgm);"></div></div>
      <div class="mbv">${mixPlan.exportedBgmLufs.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">時間軸無對白基準</div>
      <div class="mbt"><div class="mbf" style="width:${pb(mixPlan.targetBgmNoSpeech)}%;background:var(--accent);"></div></div>
      <div class="mbv">${mixPlan.targetBgmNoSpeech.toFixed(1)} LUFS</div>
    </div>
    <div class="mbr">
      <div class="mbl">時間軸對白避讓後</div>
      <div class="mbt"><div class="mbf" style="width:${pb(mixPlan.duckedBgmLufs)}%;background:var(--warn);"></div></div>
      <div class="mbv">${mixPlan.duckedBgmLufs.toFixed(1)} LUFS</div>
    </div>`;

  const crossNote = mixPlan.crossTrack && (mixPlan.crossTrack.hasLowMidClash || mixPlan.crossTrack.hasVocalCoreClash)
    ? `<div class="mix-subnote">雙軌頻譜比對：偵測到 BGM 與人聲在 ${[
        mixPlan.crossTrack.hasLowMidClash ? `${mixPlan.crossTrack.lowMidPeakFc}Hz` : null,
        mixPlan.crossTrack.hasVocalCoreClash ? `${mixPlan.crossTrack.vocalCorePeakFc}Hz` : null
      ].filter(Boolean).join('、')} 明顯重疊，已連續計算避讓深度與 Q 值並套用至 BGM 獨立輸出。</div>`
    : '';

  const stepSummary = mixPlan.bgmLevelMode === 'bed'
    ? `獨立輸出的 BGM WAV 已預先壓低至 <b>${mixPlan.exportedBgmLufs.toFixed(1)} LUFS</b>（對白墊底電平）；匯入 PR / AU 時間軸後可直接維持 <b>0.0 dB</b>、免再開 Ducking 避免重複衰減。`
    : mixPlan.bgmLevelMode === 'reference'
    ? `步驟一：BGM 匯出檔已對齊 <b>${mixPlan.exportedBgmLufs.toFixed(1)} LUFS</b>，進 PR / AU 維持 <b>0.0 dB</b>。<br>步驟二：對白段設定 Essential Sound Duck <b>${mixPlan.duckAmountDb} dB</b> 至約 <b>${mixPlan.duckedBgmLufs.toFixed(1)} LUFS</b>（Attack ${mixPlan.attackMs} ms / Release ${mixPlan.releaseMs} ms）。`
    : `步驟一：BGM 匯出檔保留原曲 <b>${ba.kwRms.toFixed(1)} LUFS</b>，進 PR / AU 先設 Track/Clip Gain <b>${mixPlan.bgmBaseGainDb >= 0 ? '+' : ''}${mixPlan.bgmBaseGainDb.toFixed(1)} dB</b> 對齊 <b>${mixPlan.targetBgmNoSpeech.toFixed(1)} LUFS</b>。<br>步驟二：對白段設定 Essential Sound Duck <b>${mixPlan.duckAmountDb} dB</b> 至約 <b>${mixPlan.duckedBgmLufs.toFixed(1)} LUFS</b>（Attack ${mixPlan.attackMs} ms / Release ${mixPlan.releaseMs} ms）。`;

  elements.mixNote.innerHTML = `<div class="mixnote">
    人聲參考 <b>${mixPlan.voiceRefLufs.toFixed(1)} LUFS</b> · BGM 輸出模式：<b>${escapeHtml(mixPlan.bgmModeMeta.label)}</b> · 內容類型：<b>${escapeHtml(mixPlan.dm.label)}</b><br>
    ${stepSummary}
    ${crossNote}
  </div>`;

  renderFxList(elements.mixFxList, mixPlan.effects, 'mix');
}
