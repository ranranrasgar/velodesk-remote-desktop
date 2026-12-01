import type { AudioFramePacket } from "./packetCodec";

/**
 * Gapless low-latency Web Audio PCM16 player with drift protection
 * so remote YouTube / app sound stays synchronized with screen video.
 */
export class RemoteAudioPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private nextPlayTime = 0;
  private muted = false;
  private volume = 1;
  private closed = false;

  private ensureContext(): AudioContext | null {
    if (this.closed || typeof window === "undefined") return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.muted ? 0 : this.volume;
      this.gain.connect(this.ctx.destination);
      this.nextPlayTime = this.ctx.currentTime + 0.05;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.gain && this.ctx) {
      this.gain.gain.setValueAtTime(
        muted ? 0 : this.volume,
        this.ctx.currentTime
      );
    }
    if (!muted) {
      this.unlock();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.gain && this.ctx && !this.muted) {
      this.gain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  pushFrame(frame: AudioFramePacket) {
    if (this.closed || this.muted || frame.encoding !== 0) return;
    const channels = Math.max(1, Math.min(2, frame.channels || 2));
    const sampleRate = Math.max(8000, Math.min(192000, frame.sampleRate || 48000));
    const totalSamples = Math.floor(frame.payload.byteLength / 2);
    const frameCount = Math.floor(totalSamples / channels);
    if (frameCount <= 0) return;

    const ctx = this.ensureContext();
    if (!ctx || !this.gain) return;

    const audioBuf = ctx.createBuffer(channels, frameCount, sampleRate);
    const view = new DataView(
      frame.payload.buffer,
      frame.payload.byteOffset,
      frame.payload.byteLength
    );

    const chanData: Float32Array[] = [];
    for (let ch = 0; ch < channels; ch++) {
      chanData.push(audioBuf.getChannelData(ch));
    }

    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < channels; ch++) {
        const byteOff = (i * channels + ch) * 2;
        chanData[ch][i] = view.getInt16(byteOff, true) / 32768;
      }
    }

    const now = ctx.currentTime;
    // Snap jitter buffer cleanly if we hit an underrun or drifted >300ms behind live.
    if (this.nextPlayTime < now + 0.015 || this.nextPlayTime > now + 0.3) {
      this.nextPlayTime = now + 0.045;
    }

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(this.gain);
    src.start(this.nextPlayTime);
    this.nextPlayTime += audioBuf.duration;
  }

  dispose() {
    this.closed = true;
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      this.gain = null;
      void ctx.close().catch(() => {});
    }
  }
}
