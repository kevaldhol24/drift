// Tiny synthesized engine + gravel slide audio. Starts on first user gesture.
export class CarAudio {
  constructor() { this.ctx = null; this.muted = localStorage.getItem('drift.muted') === '1'; this.gear = 1; this.rpm = 900; }

  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.6; this.master.connect(ctx.destination);

    // engine: two detuned saws + sub square through a lowpass with a little drive
    this.eFilter = ctx.createBiquadFilter(); this.eFilter.type = 'lowpass'; this.eFilter.Q.value = 3;
    this.eGain = ctx.createGain(); this.eGain.gain.value = 0.0;
    const shaper = ctx.createWaveShaper(); const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.oscs = [['sawtooth', 1, 0.32], ['sawtooth', 1.007, 0.25], ['square', 0.5, 0.22]].map(([type, mul, g]) => {
      const o = ctx.createOscillator(); o.type = type; const gg = ctx.createGain(); gg.gain.value = g;
      o.connect(gg).connect(shaper); o.start(); return { o, mul };
    });
    shaper.connect(this.eFilter).connect(this.eGain).connect(this.master);

    // gravel/skid: looped noise through band-pass
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = last * 0.6 + w * 0.4; d[i] = Math.random() < 0.02 ? w : last; }
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    this.sFilter = ctx.createBiquadFilter(); this.sFilter.type = 'bandpass'; this.sFilter.frequency.value = 900; this.sFilter.Q.value = 0.7;
    this.sGain = ctx.createGain(); this.sGain.gain.value = 0;
    src.connect(this.sFilter).connect(this.sGain).connect(this.master); src.start();

    // impact thud
    this.noiseBuf = buf;
  }

  setMuted(m) {
    this.muted = m; localStorage.setItem('drift.muted', m ? '1' : '0');
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.6, this.ctx.currentTime, 0.05);
  }

  update(dt, car, throttle, onRoad) {
    if (!this.ctx) return;
    const ratios = [0, 3.4, 2.2, 1.6, 1.25, 1.0];
    const v = Math.abs(car.fwdSpeed);
    // simple auto gearbox
    const wheelRpm = (g) => 900 + v * ratios[g] * 95;
    if (this.gear < 5 && wheelRpm(this.gear) > 7200) this.gear++;
    if (this.gear > 1 && wheelRpm(this.gear - 1) < 5200) this.gear--;
    let target = wheelRpm(this.gear) + car.wheelSpin * 2500 * throttle + car.rearSlide * throttle * 1800;
    if (v < 1) target = 900 + throttle * 4500;
    target = Math.min(target, 7800);
    this.rpm += (target - this.rpm) * Math.min(1, dt * 9);
    const t = this.ctx.currentTime, f = this.rpm / 60 * 0.5;
    for (const { o, mul } of this.oscs) o.frequency.setTargetAtTime(f * mul, t, 0.03);
    this.eFilter.frequency.setTargetAtTime(500 + this.rpm * 0.35 + throttle * 900, t, 0.05);
    this.eGain.gain.setTargetAtTime(0.16 + throttle * 0.16, t, 0.05);
    const slide = Math.min(1, car.rearSlide * Math.min(1, car.speed / 10));
    this.sGain.gain.setTargetAtTime(slide * (onRoad ? 0.55 : 0.3), t, 0.06);
    this.sFilter.frequency.setTargetAtTime(onRoad ? 700 + car.speed * 12 : 400, t, 0.1);
  }

  thump(strength) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 220;
    const g = ctx.createGain(); g.gain.value = Math.min(1.2, strength);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    src.connect(f).connect(g).connect(this.master); src.start(); src.stop(ctx.currentTime + 0.4);
  }
}
