import { clamp } from '../config.js';

/**
 * High-DPI Interactive Waveform Renderer using precomputed Worker peaks (zero main-thread sample scan).
 */
export function drawWaveform(canvas, waveform, {
  trackId = 'voice',
  progressRatio = 0,
  mode = 'tuned'
} = {}) {
  if (!canvas || !waveform || !waveform.min || !waveform.max) return;
  const parentWidth = canvas.parentElement ? canvas.parentElement.clientWidth - 24 : 800;
  const w = Math.max(200, parentWidth);
  const h = 76;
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

  const mid = h / 2;
  const bins = waveform.bins || waveform.min.length;
  const playX = clamp(progressRatio, 0, 1) * w;

  const baseColor = trackId === 'voice'
    ? (mode === 'tuned' ? 'rgba(52, 211, 153, 0.72)' : 'rgba(148, 163, 184, 0.55)')
    : (mode === 'tuned' ? 'rgba(96, 165, 250, 0.72)' : 'rgba(148, 163, 184, 0.55)');
  const playedColor = trackId === 'voice'
    ? (mode === 'tuned' ? 'rgba(52, 211, 153, 1)' : 'rgba(203, 213, 225, 0.9)')
    : (mode === 'tuned' ? 'rgba(96, 165, 250, 1)' : 'rgba(203, 213, 225, 0.9)');
  const peakColor = 'rgba(245, 158, 11, 0.95)';

  // Center baseline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(w, mid);
  ctx.stroke();

  const barStep = w / bins;
  const barW = Math.max(1, Math.floor(barStep));
  for (let i = 0; i < bins; i++) {
    const x = i * barStep;
    const minV = clamp(waveform.min[i], -1, 1);
    const maxV = clamp(waveform.max[i], -1, 1);
    const yTop = mid - maxV * (mid - 4);
    const yBot = mid - minV * (mid - 4);
    const isNearPeak = waveform.nearPeak && waveform.nearPeak[i];
    ctx.fillStyle = isNearPeak ? peakColor : (x <= playX ? playedColor : baseColor);
    ctx.fillRect(x, yTop, barW, Math.max(1.5, yBot - yTop));
  }

  // Playhead indicator
  if (progressRatio > 0 && progressRatio < 1) {
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playX, 2);
    ctx.lineTo(playX, h - 2);
    ctx.stroke();
  }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
