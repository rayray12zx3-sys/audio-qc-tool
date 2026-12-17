import { clamp } from '../config.js';

/**
 * Pure Raw Audio Inspection Player (zero filtering / zero DSP).
 * Plays 3-second raw source segments (single-shot or loop) for inspecting detected problem timestamps.
 */
export class RawInspectionPlayer {
  constructor() {
    this.SEGMENT_SEC = 3.0;
    this.ctx = null;
    this.target = null; // 'voice' | 'bgm' | null
    this.buffer = null;
    this.isPlaying = false;
    this.loopSegment = false;
    this.segmentStart = 0;
    this.segmentEnd = 0;
    this.offsetSec = 0;
    this.durationSec = 0;
    this.startedAt = 0;
    this.source = null;
    this.rafId = 0;
    this.onTimeUpdate = null;
    this.onEnded = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  getSegment() {
    return {
      startSec: this.segmentStart,
      endSec: this.segmentEnd,
      active: this.segmentEnd > this.segmentStart
    };
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.offsetSec;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAt);
    if (this.loopSegment) {
      const segLen = Math.max(0.05, this.segmentEnd - this.segmentStart);
      return this.segmentStart + (((this.offsetSec - this.segmentStart) + elapsed) % segLen);
    }
    return clamp(this.offsetSec + elapsed, this.segmentStart, this.segmentEnd);
  }

  _teardownSource() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {}
      this.source = null;
    }
  }

  _startFrom(playFromSec) {
    if (!this.buffer || this.durationSec <= 0) return;
    this._teardownSource();

    const ctx = this.ensureContext();
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(ctx.destination);

    const startPos = clamp(
      playFromSec,
      this.segmentStart,
      Math.max(this.segmentStart, this.segmentEnd - 0.02)
    );

    if (this.loopSegment) {
      src.loop = true;
      src.loopStart = this.segmentStart;
      src.loopEnd = this.segmentEnd;
      src.start(0, startPos);
    } else {
      const remaining = Math.max(0.02, this.segmentEnd - startPos);
      src.onended = () => {
        if (!this.isPlaying || this.source !== src) return;
        this.isPlaying = false;
        this.source = null;
        this.offsetSec = this.segmentStart;
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = 0;
        }
        if (this.onTimeUpdate) this.onTimeUpdate(this.segmentStart, this.durationSec, false);
        if (this.onEnded) this.onEnded();
      };
      src.start(0, startPos, remaining);
    }

    this.source = src;
    this.offsetSec = startPos;
    this.startedAt = ctx.currentTime;
    this.isPlaying = true;

    const tick = () => {
      if (!this.isPlaying) return;
      const t = this.getCurrentTime();
      if (this.onTimeUpdate) this.onTimeUpdate(t, this.durationSec, true);
      this.rafId = requestAnimationFrame(tick);
    };
    tick();
  }

  playSegment(target, audioBuffer, startSec = 0, segmentDur = this.SEGMENT_SEC) {
    if (!audioBuffer || audioBuffer.duration <= 0) return;
    this._teardownSource();

    this.target = target;
    this.buffer = audioBuffer;
    this.durationSec = audioBuffer.duration;

    const segStart = clamp(startSec, 0, Math.max(0, this.durationSec - 0.05));
    const segEnd = clamp(
      segStart + segmentDur,
      Math.min(this.durationSec, segStart + 0.05),
      this.durationSec
    );
    this.segmentStart = segStart;
    this.segmentEnd = segEnd;
    this._startFrom(segStart);
  }

  togglePlay(target, audioBuffer) {
    if (!audioBuffer || audioBuffer.duration <= 0) return;
    if (this.isPlaying && this.target === target) {
      this.pause();
      return;
    }
    if (
      this.target === target &&
      this.buffer === audioBuffer &&
      this.segmentEnd > this.segmentStart
    ) {
      const resumePos = (this.offsetSec >= this.segmentStart && this.offsetSec < this.segmentEnd - 0.03)
        ? this.offsetSec
        : this.segmentStart;
      this._startFrom(resumePos);
      return;
    }
    this.playSegment(target, audioBuffer, 0, this.SEGMENT_SEC);
  }

  setLoop(enabled) {
    this.loopSegment = Boolean(enabled);
    if (this.isPlaying && this.buffer && this.target) {
      const cur = this.getCurrentTime();
      this._startFrom(cur);
    }
  }

  pause() {
    if (!this.isPlaying) return;
    const current = this.getCurrentTime();
    this._teardownSource();
    this.isPlaying = false;
    this.offsetSec = current;
    if (this.onTimeUpdate) this.onTimeUpdate(this.offsetSec, this.durationSec, false);
  }

  stop(reset = false) {
    const current = this.getCurrentTime();
    this._teardownSource();
    this.isPlaying = false;
    if (reset) {
      this.target = null;
      this.buffer = null;
      this.segmentStart = 0;
      this.segmentEnd = 0;
      this.offsetSec = 0;
      this.durationSec = 0;
    } else {
      this.offsetSec = current;
    }
    if (this.onTimeUpdate) this.onTimeUpdate(this.offsetSec, this.durationSec, false);
  }
}
