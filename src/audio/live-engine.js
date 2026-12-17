import { clamp, dbToGain } from '../config.js';

/**
 * Build Voice Web Audio FX graph (used identically by both Live A/B preview and OfflineAudioContext export).
 * Canonical order: Clip Gain -> Repair (DeNoise subtle high/low clean + DeEsser dynamic cut) -> Dynamics -> EQ -> Limiter.
 */
export function buildVoiceWebAudioGraph(ctx, inputNode, settings, { includePreviewLimiter = true } = {}) {
  let node = inputNode;

  // Step 0: Clip Gain
  const clipGain = ctx.createGain();
  clipGain.gain.value = dbToGain(clamp(settings.clipGainDb || 0, -24, 24));
  node.connect(clipGain);
  node = clipGain;

  // Step 1a: Gentle DeNoise coloration safeguard (sub-rumble + very high air hiss rolloff when high denoise requested)
  if (settings.denoise?.enabled && settings.denoise.amountPct > 5) {
    const amount = clamp(settings.denoise.amountPct, 0, 80) / 80;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    // Gently tame extreme ultrasonic hiss proportionally to denoise amount (15.5kHz down to 10.5kHz)
    lp.frequency.value = 15500 - amount * 5000;
    lp.Q.value = 0.707;
    node.connect(lp);
    node = lp;
  }

  // Step 1b: DeEsser (precision sibilance band attenuation centered on detected peak)
  if (settings.deesser?.enabled && settings.deesser.attenuationDb < -0.2) {
    const deEss = ctx.createBiquadFilter();
    deEss.type = 'peaking';
    deEss.frequency.value = clamp(settings.deesser.freqHz || 6300, 4000, 10000);
    deEss.Q.value = 2.6;
    // Scale broadband attenuation conservatively for static/live preview so speech stays natural
    deEss.gain.value = clamp(settings.deesser.attenuationDb * 0.55, -10, 0);
    node.connect(deEss);
    node = deEss;
  }

  // Step 2: Dynamics Compressor + MakeUp (with data-driven continuous Attack / Release)
  if (settings.dynamics?.enabled) {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = clamp(settings.dynamics.thresholdDb ?? -20, -60, 0);
    comp.knee.value = 6;
    comp.ratio.value = clamp(settings.dynamics.ratio ?? 3, 1, 20);
    comp.attack.value = clamp((settings.dynamics.attackMs ?? 10) / 1000, 0.002, 0.1);
    comp.release.value = clamp((settings.dynamics.releaseMs ?? 150) / 1000, 0.04, 0.5);
    node.connect(comp);
    node = comp;

    if (Math.abs(settings.dynamics.makeUpDb || 0) > 0.05) {
      const mk = ctx.createGain();
      mk.gain.value = dbToGain(clamp(settings.dynamics.makeUpDb, -12, 18));
      node.connect(mk);
      node = mk;
    }
  }

  // Step 3: Parametric EQ (with continuous dynamic Q)
  if (settings.eq?.enabled) {
    if ((settings.eq.hpFreqHz || 0) >= 30) {
      const hp1 = ctx.createBiquadFilter();
      hp1.type = 'highpass';
      hp1.frequency.value = clamp(settings.eq.hpFreqHz, 30, 200);
      hp1.Q.value = 0.707;
      const hp2 = ctx.createBiquadFilter();
      hp2.type = 'highpass';
      hp2.frequency.value = hp1.frequency.value;
      hp2.Q.value = 0.707;
      node.connect(hp1);
      hp1.connect(hp2);
      node = hp2;
    }
    if (Math.abs(settings.eq.mudGainDb || 0) >= 0.2) {
      const mud = ctx.createBiquadFilter();
      mud.type = 'peaking';
      mud.frequency.value = clamp(settings.eq.mudFreqHz || 315, 160, 600);
      mud.Q.value = clamp(settings.eq.mudQ ?? 1.4, 0.5, 4.0);
      mud.gain.value = clamp(settings.eq.mudGainDb, -12, 6);
      node.connect(mud);
      node = mud;
    }
    if (Math.abs(settings.eq.presGainDb || 0) >= 0.2) {
      const pres = ctx.createBiquadFilter();
      pres.type = 'peaking';
      pres.frequency.value = clamp(settings.eq.presFreqHz || 2500, 1500, 6000);
      pres.Q.value = clamp(settings.eq.presQ ?? 1.0, 0.5, 4.0);
      pres.gain.value = clamp(settings.eq.presGainDb, -6, 8);
      node.connect(pres);
      node = pres;
    }
    if (Math.abs(settings.eq.airGainDb || 0) >= 0.2) {
      const air = ctx.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 12000;
      air.gain.value = clamp(settings.eq.airGainDb, -3, 4);
      node.connect(air);
      node = air;
    }
  }

  // Step 4: Fast protective limiter for live preview (offline export runs true 4x Look-Ahead Limiter in Worker)
  if (includePreviewLimiter && settings.limiter?.enabled) {
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = clamp(settings.limiter.ceilingDbtp ?? -1.0, -6, -0.3);
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.002;
    lim.release.value = 0.05;
    node.connect(lim);
    node = lim;
  }

  return node;
}

/**
 * Build BGM Web Audio FX graph (HP -> Cross-Track Masking EQ -> Mid-Side Stereo Expander -> Dynamics -> Optional Level Preview & Limiter).
 */
export function buildBgmWebAudioGraph(
  ctx,
  inputNode,
  settings,
  channelCount = 2,
  { includeLevelGain = false, includePreviewLimiter = false } = {}
) {
  let node = inputNode;

  // Step 1: HP Filter (-12 dB/oct)
  if (settings.hp?.enabled && (settings.hp.hpFreqHz || 0) >= 30) {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = clamp(settings.hp.hpFreqHz, 30, 160);
    hp.Q.value = 0.707;
    node.connect(hp);
    node = hp;
  }

  // Step 2: Masking EQ (with continuous dynamic Q)
  if (settings.maskeq?.enabled) {
    if (Math.abs(settings.maskeq.lowMidCutDb || 0) >= 0.2) {
      const lm = ctx.createBiquadFilter();
      lm.type = 'peaking';
      lm.frequency.value = clamp(settings.maskeq.lowMidFreqHz || 350, 180, 600);
      lm.Q.value = clamp(settings.maskeq.lowMidQ ?? 1.0, 0.5, 4.0);
      lm.gain.value = clamp(settings.maskeq.lowMidCutDb, -12, 0);
      node.connect(lm);
      node = lm;
    }
    if (Math.abs(settings.maskeq.vocalCutDb || 0) >= 0.2) {
      const vc = ctx.createBiquadFilter();
      vc.type = 'peaking';
      vc.frequency.value = clamp(settings.maskeq.vocalFreqHz || 1600, 700, 4500);
      vc.Q.value = clamp(settings.maskeq.vocalQ ?? 1.2, 0.5, 4.0);
      vc.gain.value = clamp(settings.maskeq.vocalCutDb, -12, 0);
      node.connect(vc);
      node = vc;
    }
  }

  // Step 3: Mid-Side Stereo Width (for stereo buffers)
  if (settings.stereoexp?.enabled && channelCount >= 2 && (settings.stereoexp.widthPct || 100) !== 100) {
    const width = clamp((settings.stereoexp.widthPct || 130) / 100, 0.5, 1.8);
    // L' = ((1+w)/2)*L + ((1-w)/2)*R, R' = ((1-w)/2)*L + ((1+w)/2)*R
    const same = (1 + width) * 0.5;
    const cross = (1 - width) * 0.5;
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const gLL = ctx.createGain(); gLL.gain.value = same;
    const gRL = ctx.createGain(); gRL.gain.value = cross;
    const gLR = ctx.createGain(); gLR.gain.value = cross;
    const gRR = ctx.createGain(); gRR.gain.value = same;
    node.connect(splitter);
    splitter.connect(gLL, 0);
    splitter.connect(gRL, 1);
    splitter.connect(gLR, 0);
    splitter.connect(gRR, 1);
    gLL.connect(merger, 0, 0);
    gRL.connect(merger, 0, 0);
    gLR.connect(merger, 0, 1);
    gRR.connect(merger, 0, 1);
    node = merger;
  }

  // Step 4: Gentle Dynamics (with continuous Attack / Release)
  if (settings.bgmdyn?.enabled) {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = clamp(settings.bgmdyn.thresholdDb ?? -18, -60, 0);
    comp.knee.value = 8;
    comp.ratio.value = clamp(settings.bgmdyn.ratio ?? 2.5, 1, 10);
    comp.attack.value = clamp((settings.bgmdyn.attackMs ?? 20) / 1000, 0.005, 0.1);
    comp.release.value = clamp((settings.bgmdyn.releaseMs ?? 200) / 1000, 0.05, 0.5);
    node.connect(comp);
    node = comp;
  }

  // Optional live audition level preview (offline WAV export applies exact K-weighted LUFS trim in Worker)
  if (includeLevelGain && Math.abs(settings.previewGainDb || 0) > 0.05) {
    const lvlGain = ctx.createGain();
    lvlGain.gain.value = dbToGain(clamp(settings.previewGainDb, -30, 18));
    node.connect(lvlGain);
    node = lvlGain;
  }

  if (includePreviewLimiter) {
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = clamp(settings.limiterCeilingDbtp ?? -1.0, -6, -0.3);
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.002;
    lim.release.value = 0.05;
    node.connect(lim);
    node = lim;
  }

  return node;
}

/**
 * Offline render of a single track through its active Web Audio FX chain (excluding Look-Ahead Limiter
 * and final LUFS trim, which run with 4x True-Peak precision inside the Worker).
 */
export async function renderTrackOffline(audioBuffer, trackId, effectiveSettings) {
  const chCount = Math.max(1, audioBuffer.numberOfChannels);
  const offCtx = new OfflineAudioContext(chCount, audioBuffer.length, audioBuffer.sampleRate);
  const src = offCtx.createBufferSource();
  src.buffer = audioBuffer;

  const outNode = trackId === 'voice'
    ? buildVoiceWebAudioGraph(offCtx, src, effectiveSettings, { includePreviewLimiter: false })
    : buildBgmWebAudioGraph(offCtx, src, effectiveSettings, chCount, { includeLevelGain: false, includePreviewLimiter: false });

  outNode.connect(offCtx.destination);
  src.start(0);
  const rendered = await offCtx.startRendering();
  const channels = Array.from({ length: rendered.numberOfChannels }, (_, c) => new Float32Array(rendered.getChannelData(c)));
  return { channels, sampleRate: rendered.sampleRate };
}

/**
 * Live click-free A/B Audition Controller for independent stems ('voice' | 'bgm').
 */
export class LiveAuditionEngine {
  constructor() {
    this.ctx = null;
    this.mode = 'tuned'; // 'original' | 'tuned'
    this.target = null;  // 'voice' | 'bgm'
    this.isPlaying = false;
    this.startedAt = 0;
    this.offsetSec = 0;
    this.durationSec = 0;
    this.sources = [];
    this.dryGain = null;
    this.wetGain = null;
    this.rafId = 0;
    this.onTimeUpdate = null;
    this.onEnded = null;
    this.lastConfig = null;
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

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.offsetSec;
    return clamp(this.offsetSec + (this.ctx.currentTime - this.startedAt), 0, this.durationSec);
  }

  setMode(mode) {
    this.mode = mode === 'original' ? 'original' : 'tuned';
    if (this.ctx && this.dryGain && this.wetGain) {
      const now = this.ctx.currentTime;
      const dryTarget = this.mode === 'original' ? 1 : 0;
      const wetTarget = this.mode === 'tuned' ? 1 : 0;
      this.dryGain.gain.cancelScheduledValues(now);
      this.wetGain.gain.cancelScheduledValues(now);
      this.dryGain.gain.setValueAtTime(this.dryGain.gain.value, now);
      this.wetGain.gain.setValueAtTime(this.wetGain.gain.value, now);
      this.dryGain.gain.linearRampToValueAtTime(dryTarget, now + 0.025);
      this.wetGain.gain.linearRampToValueAtTime(wetTarget, now + 0.025);
    }
  }

  stop(resetOffset = false) {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    const current = this.getCurrentTime();
    this.sources.forEach(s => {
      try { s.onended = null; s.stop(); s.disconnect(); } catch {}
    });
    this.sources = [];
    this.dryGain = null;
    this.wetGain = null;
    this.isPlaying = false;
    this.offsetSec = resetOffset ? 0 : current;
    if (this.onTimeUpdate) this.onTimeUpdate(this.offsetSec, this.durationSec, false);
  }

  /**
   * Play or resume from offsetSec with current config.
   */
  play(config, startOffset = null) {
    this.lastConfig = config;
    const prevTarget = this.target;
    this.stop(false);
    this.target = config.target;

    const ctx = this.ensureContext();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    dryGain.gain.value = this.mode === 'original' ? 1 : 0;
    wetGain.gain.value = this.mode === 'tuned' ? 1 : 0;
    dryGain.connect(ctx.destination);
    wetGain.connect(ctx.destination);
    this.dryGain = dryGain;
    this.wetGain = wetGain;

    const primaryBuf = config.target === 'bgm' ? config.bgmBuffer : config.voiceBuffer;
    if (!primaryBuf) return;
    this.durationSec = primaryBuf.duration;
    const baseOffset = startOffset !== null
      ? startOffset
      : (prevTarget === config.target && this.offsetSec < this.durationSec - 0.05 ? this.offsetSec : 0);
    this.offsetSec = clamp(baseOffset, 0, Math.max(0, this.durationSec - 0.01));

    if (config.target === 'voice' || config.target === 'bgm') {
      const src = ctx.createBufferSource();
      src.buffer = primaryBuf;
      src.connect(dryGain);
      const wetOut = config.target === 'voice'
        ? buildVoiceWebAudioGraph(ctx, src, config.effectiveSettings, { includePreviewLimiter: true })
        : buildBgmWebAudioGraph(ctx, src, config.effectiveSettings, primaryBuf.numberOfChannels, {
            includeLevelGain: true,
            includePreviewLimiter: true
          });
      wetOut.connect(wetGain);
      src.onended = () => {
        if (!this.isPlaying) return;
        this.isPlaying = false;
        this.offsetSec = 0;
        if (this.rafId) cancelAnimationFrame(this.rafId);
        this.rafId = 0;
        if (this.onTimeUpdate) this.onTimeUpdate(0, this.durationSec, false);
        if (this.onEnded) this.onEnded();
      };
      src.start(0, this.offsetSec);
      this.sources.push(src);
    }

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

  seek(timeSec) {
    if (!this.lastConfig) return;
    const clamped = clamp(timeSec, 0, Math.max(0, this.durationSec - 0.01));
    if (this.isPlaying) {
      this.play(this.lastConfig, clamped);
    } else {
      this.offsetSec = clamped;
      if (this.onTimeUpdate) this.onTimeUpdate(clamped, this.durationSec, false);
    }
  }

  refreshLiveParams(newConfig) {
    if (!this.isPlaying || this.target !== newConfig.target) {
      this.lastConfig = newConfig;
      return;
    }
    const pos = this.getCurrentTime();
    this.play(newConfig, pos);
  }
}
