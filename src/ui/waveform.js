import { clamp } from '../config.js';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

const MARKER_STYLES = {
  peak: { fill: 'rgba(239, 68, 68, 0.18)', accent: '#ef4444' },
  loud: { fill: 'rgba(251, 146, 60, 0.16)', accent: '#fb923c' },
  quiet: { fill: 'rgba(56, 189, 248, 0.15)', accent: '#38bdf8' },
  sibilance: { fill: 'rgba(245, 158, 11, 0.18)', accent: '#f59e0b' },
  noise: { fill: 'rgba(168, 85, 247, 0.18)', accent: '#a855f7' }
};

/**
 * High-DPI Interactive Waveform Renderer with problem-zone overlays and active 3s inspection window.
 */
export function drawWaveform(canvas, waveform, {
  trackId = 'voice',
  progressRatio = 0,
  durationSec = 0,
  markers = [],
  activeSegment = null
} = {}) {
  if (!canvas || !waveform || !waveform.min || !waveform.max) return;
  const parentWidth = canvas.parentElement ? canvas.parentElement.clientWidth - 24 : 800;
  const w = Math.max(200, parentWidth);
  const h = 84;
  const dpr = window.devicePixelRatio || 1;

  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const dur = Math.max(durationSec || 0, 0.01);
  const safeMarkers = Array.isArray(markers) ? markers : [];

  // 1. Problem zone background highlights & top strip ticks
  for (const m of safeMarkers) {
    const style = MARKER_STYLES[m.type];
    if (!style) continue;
    const x0 = clamp((m.startSec / dur) * w, 0, w);
    const x1 = clamp((m.endSec / dur) * w, 0, w);
    const segW = Math.max(3, x1 - x0);
    ctx.fillStyle = style.fill;
    ctx.fillRect(x0, 0, segW, h);
    ctx.fillStyle = style.accent;
    ctx.fillRect(x0, 0, segW, 3);
  }

  // 2. Active 3-second inspection segment highlight
  if (activeSegment && activeSegment.endSec > activeSegment.startSec) {
    const sx0 = clamp((activeSegment.startSec / dur) * w, 0, w);
    const sx1 = clamp((activeSegment.endSec / dur) * w, 0, w);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillRect(sx0, 3, Math.max(2, sx1 - sx0), h - 3);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sx0 + 0.5, 3.5, Math.max(1, sx1 - sx0 - 1), h - 4);
  }

  // 3. Center baseline
  const mid = h / 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(w, mid);
  ctx.stroke();

  // 4. Raw waveform bars (tinting peak-exceedance bins in red)
  const bins = waveform.bins || waveform.min.length;
  const playX = clamp(progressRatio, 0, 1) * w;
  const baseColor = trackId === 'voice'
    ? 'rgba(52, 211, 153, 0.65)'
    : trackId === 'qc'
    ? 'rgba(245, 158, 11, 0.65)'
    : 'rgba(96, 165, 250, 0.65)';
  const playedColor = trackId === 'voice'
    ? 'rgba(52, 211, 153, 1)'
    : trackId === 'qc'
    ? 'rgba(245, 158, 11, 1)'
    : 'rgba(96, 165, 250, 1)';
  const peakColor = 'rgba(239, 68, 68, 0.95)';
  const peakMarkers = safeMarkers.filter(m => m.type === 'peak');

  const barStep = w / bins;
  const barW = Math.max(1, Math.floor(barStep));
  for (let i = 0; i < bins; i++) {
    const x = i * barStep;
    const binSec = ((i + 0.5) / bins) * dur;
    const minV = clamp(waveform.min[i], -1, 1);
    const maxV = clamp(waveform.max[i], -1, 1);
    const yTop = mid - maxV * (mid - 6);
    const yBot = mid - minV * (mid - 6);
    const isNearPeak = (waveform.nearPeak && waveform.nearPeak[i])
      || peakMarkers.some(m => binSec >= m.startSec - 0.05 && binSec <= m.endSec + 0.05);
    ctx.fillStyle = isNearPeak ? peakColor : (x <= playX ? playedColor : baseColor);
    ctx.fillRect(x, yTop, barW, Math.max(1.5, yBot - yTop));
  }

  // 5. Playhead indicator
  if (progressRatio > 0 && progressRatio <= 1) {
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playX, 3);
    ctx.lineTo(playX, h - 2);
    ctx.stroke();
  }
}

export function renderWaveformMarkers(container, topMarkers, trackId) {
  if (!container) return;
  const list = Array.isArray(topMarkers) ? topMarkers.slice(0, 5) : [];
  if (list.length === 0) {
    container.innerHTML = '<div class="wf-empty-note">未偵測到超過目標峰值上限之爆音、明顯齒音或底噪停頓段；點擊波形任意處即可播放 3 秒原音。</div>';
    return;
  }

  const chips = list.map(m => `
    <button
      type="button"
      class="wf-chip wf-chip-${esc(m.type)}"
      data-track="${esc(trackId)}"
      data-time="${m.startSec.toFixed(2)}"
      title="${esc(m.detail)}"
    >
      <span class="wf-dot" aria-hidden="true"></span>
      <span>${esc(m.label)}</span>
      <span class="wf-chip-time">${esc(formatTime(m.startSec))}</span>
    </button>
  `).join('');

  const hasLoudOrQuiet = list.some(m => m.type === 'loud' || m.type === 'quiet');
  const segmentLegend = hasLoudOrQuiet
    ? '<span class="wf-legend-item"><span class="wf-dot loud" aria-hidden="true"></span>段落偏大聲</span><span class="wf-legend-item"><span class="wf-dot quiet" aria-hidden="true"></span>段落偏小聲</span>'
    : '';

  container.innerHTML = `
    <div class="wf-marker-bar">
      <div class="wf-legend" aria-label="波形問題標記圖例">
        <span class="wf-legend-item"><span class="wf-dot peak" aria-hidden="true"></span>爆音風險</span>
        ${segmentLegend}
        <span class="wf-legend-item"><span class="wf-dot sibilance" aria-hidden="true"></span>齒音偏重</span>
        <span class="wf-legend-item"><span class="wf-dot noise" aria-hidden="true"></span>底噪停頓</span>
      </div>
      <div class="wf-chips" role="group" aria-label="問題時間點快速跳轉">${chips}</div>
    </div>`;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
