// Audio engine: microphone with clean-voice processing, system sound, a mixer
// that feeds the recorder, and level meters.

export interface MicOptions {
  deviceId: string;
  echo: boolean;
  noise: boolean;
  agc: boolean;
  enhance: boolean;
}

export class AudioEngine {
  readonly ctx: AudioContext;
  private readonly dest: MediaStreamAudioDestinationNode;
  private readonly micGain: GainNode;
  private readonly sysGain: GainNode;
  private readonly micAnalyser: AnalyserNode;
  private readonly sysAnalyser: AnalyserNode;
  private micNodes: AudioNode[] = [];
  private sysSrc: MediaStreamAudioSourceNode | null = null;
  private buf = new Float32Array(2048);
  micStream: MediaStream | null = null;
  hasSystem = false;

  constructor() {
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.dest = this.ctx.createMediaStreamDestination();
    this.dest.channelCount = 2;
    this.micGain = this.ctx.createGain();
    this.sysGain = this.ctx.createGain();
    this.micAnalyser = this.ctx.createAnalyser();
    this.sysAnalyser = this.ctx.createAnalyser();
    this.micAnalyser.fftSize = this.sysAnalyser.fftSize = 2048;
    this.micGain.connect(this.micAnalyser);
    this.sysGain.connect(this.sysAnalyser);
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => undefined);
  }

  async openMic(opts: MicOptions): Promise<MediaStream> {
    const constraints: MediaTrackConstraints = {
      echoCancellation: opts.echo,
      noiseSuppression: opts.noise,
      autoGainControl: opts.agc,
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      sampleSize: { ideal: 24 },
    };
    if (opts.deviceId) constraints.deviceId = { exact: opts.deviceId };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    } catch (e) {
      if (!opts.deviceId) throw e;
      delete constraints.deviceId; // saved device unplugged — fall back to default
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    }
    this.closeMic();
    this.micStream = stream;
    const src = this.ctx.createMediaStreamSource(stream);
    const chain: AudioNode[] = [src];
    if (opts.enhance) {
      // Cut low rumble (desk bumps, fans) and even out loud/soft speech.
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 85;
      hp.Q.value = 0.7;
      const presence = this.ctx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 3200;
      presence.Q.value = 0.9;
      presence.gain.value = 2.5;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.knee.value = 12;
      comp.ratio.value = 3;
      comp.attack.value = 0.005;
      comp.release.value = 0.2;
      chain.push(hp, presence, comp);
    }
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
    chain[chain.length - 1].connect(this.micGain);
    this.micNodes = chain;
    await this.resume();
    return stream;
  }

  closeMic(): void {
    for (const n of this.micNodes) { try { n.disconnect(); } catch { /* already gone */ } }
    this.micNodes = [];
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
  }

  get micLabel(): string {
    return this.micStream?.getAudioTracks()[0]?.label ?? '';
  }

  attachSystem(track: MediaStreamTrack | null): void {
    try { this.sysSrc?.disconnect(); } catch { /* ignore */ }
    this.sysSrc = null;
    this.hasSystem = !!track;
    if (!track) return;
    this.sysSrc = this.ctx.createMediaStreamSource(new MediaStream([track]));
    this.sysSrc.connect(this.sysGain);
  }

  setMicVolume(pct: number): void {
    this.micGain.gain.setTargetAtTime(pct / 100, this.ctx.currentTime, 0.03);
  }

  setSysVolume(pct: number): void {
    this.sysGain.gain.setTargetAtTime(pct / 100, this.ctx.currentTime, 0.03);
  }

  /** Routes the chosen sources into the recording mix and returns its track. */
  startMix(useMic: boolean, useSys: boolean): MediaStreamTrack | null {
    this.stopMix();
    if (useMic) this.micGain.connect(this.dest);
    if (useSys) this.sysGain.connect(this.dest);
    return useMic || useSys ? this.dest.stream.getAudioTracks()[0] : null;
  }

  stopMix(): void {
    try { this.micGain.disconnect(this.dest); } catch { /* not connected */ }
    try { this.sysGain.disconnect(this.dest); } catch { /* not connected */ }
  }

  /** 0..1 loudness (dBFS mapped from -60..0) and whether it is clipping. */
  level(which: 'mic' | 'sys'): { level: number; hot: boolean } {
    if (which === 'mic' && !this.micStream) return { level: 0, hot: false };
    if (which === 'sys' && !this.hasSystem) return { level: 0, hot: false };
    const an = which === 'mic' ? this.micAnalyser : this.sysAnalyser;
    an.getFloatTimeDomainData(this.buf);
    let peak = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const v = Math.abs(this.buf[i]);
      if (v > peak) peak = v;
    }
    const db = 20 * Math.log10(peak || 1e-6);
    return { level: Math.max(0, Math.min(1, (db + 60) / 60)), hot: peak > 0.97 };
  }
}
