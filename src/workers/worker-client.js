import { analyzeAudio } from '../dsp/analysis-core.js';

export class AbortError extends Error {
  constructor(message = '已取消作業') {
    super(message);
    this.name = 'AbortError';
  }
}

/**
 * Manages dedicated Web Worker jobs per diagnostic analysis slot (e.g. 'analyze-voice', 'analyze-bgm').
 * Cancelling or starting a new job on the same slot immediately terminates the previous Worker
 * so stale CPU/memory work stops right away.
 */
export class AudioWorkerManager {
  constructor() {
    this.activeSlots = new Map();
    this.nextJobId = 1;
  }

  cancel(slot) {
    const entry = this.activeSlots.get(slot);
    if (!entry) return false;
    this.activeSlots.delete(slot);
    if (entry.worker) {
      try { entry.worker.terminate(); } catch {}
    }
    entry.reject(new AbortError('已取消目前作業'));
    return true;
  }

  runSlot(slot, payload, transferables, onProgress, fallbackFn) {
    this.cancel(slot);
    const jobId = this.nextJobId++;

    // Graceful fallback if Worker is unavailable (e.g. restricted environments or Node smoke)
    if (typeof Worker === 'undefined') {
      return Promise.resolve().then(() => fallbackFn(onProgress));
    }

    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(new URL('./audio-worker.js', import.meta.url), { type: 'module' });
      } catch {
        Promise.resolve().then(() => fallbackFn(onProgress)).then(resolve, reject);
        return;
      }

      const entry = { jobId, worker, resolve, reject };
      this.activeSlots.set(slot, entry);

      worker.onmessage = event => {
        const msg = event.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'progress') {
          if (typeof onProgress === 'function') onProgress(msg.stage, msg.progress);
          return;
        }
        if (msg.type === 'analyze-result') {
          this.activeSlots.delete(slot);
          worker.terminate();
          resolve(msg);
          return;
        }
        if (msg.type === 'error') {
          this.activeSlots.delete(slot);
          worker.terminate();
          reject(new Error(msg.message || '背景分析失敗'));
        }
      };

      worker.onerror = err => {
        if (this.activeSlots.get(slot)?.jobId !== jobId) return;
        this.activeSlots.delete(slot);
        worker.terminate();
        reject(new Error(err?.message || 'Worker 執行錯誤'));
      };

      worker.postMessage({ ...payload, jobId }, transferables);
    });
  }

  analyzeTrack(trackId, audioBuffer, onProgress, options = {}) {
    const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, c) => {
      // Copy once so the original AudioBuffer stays intact for raw waveform inspection playback
      return new Float32Array(audioBuffer.getChannelData(c));
    });
    const transfer = channels.map(ch => ch.buffer);
    return this.runSlot(
      `analyze-${trackId}`,
      {
        type: 'analyze',
        channels,
        sampleRate: audioBuffer.sampleRate,
        duration: audioBuffer.duration,
        options
      },
      transfer,
      onProgress,
      progress => ({ analysis: analyzeAudio(audioBuffer, progress, options) })
    ).then(res => res.analysis);
  }
}
