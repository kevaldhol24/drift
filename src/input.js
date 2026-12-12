// Keyboard, touch and gamepad input merged into one analog state.
import { clamp } from './noise.js';

export class Input {
  constructor() {
    this.keys = new Set();
    this.state = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
    this.kbSteer = 0;
    this.touch = { steer: 0, gas: 0, brake: 0, hb: 0, steerId: null, x0: 0 };
    this.onAction = () => {};
    this.usingTouch = false;
    addEventListener('keydown', (e) => {
      if (e.repeat) { if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault(); return; }
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      const map = { KeyR: 'reset', KeyC: 'camera', KeyM: 'mute', KeyF: 'fps', Escape: 'pause', KeyP: 'pause' };
      if (map[e.code]) this.onAction(map[e.code]);
      this.onAction('any');
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  bindTouch(root) {
    const pad = root.querySelector('#steerpad'), knob = root.querySelector('#steerknob');
    const range = () => Math.min(90, innerWidth * 0.12);
    pad.addEventListener('pointerdown', (e) => {
      this.usingTouch = true;
      this.touch.steerId = e.pointerId; this.touch.x0 = e.clientX;
      pad.setPointerCapture(e.pointerId);
      knob.style.left = e.clientX - pad.getBoundingClientRect().left + 'px';
      knob.style.top = e.clientY - pad.getBoundingClientRect().top + 'px';
      knob.classList.add('on');
      this.onAction('any');
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.touch.steerId) return;
      let dx = e.clientX - this.touch.x0;
      const R = range();
      if (Math.abs(dx) > R) { this.touch.x0 += dx - Math.sign(dx) * R; dx = Math.sign(dx) * R; } // floating origin
      this.touch.steer = -dx / R;
      knob.style.setProperty('--dx', dx + 'px');
    });
    const end = (e) => {
      if (e.pointerId !== this.touch.steerId) return;
      this.touch.steerId = null; this.touch.steer = 0;
      knob.classList.remove('on'); knob.style.setProperty('--dx', '0px');
    };
    pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);

    const hold = (id, key) => {
      const el = root.querySelector(id);
      const on = (e) => { e.preventDefault(); this.usingTouch = true; this.touch[key] = 1; el.classList.add('on'); el.setPointerCapture?.(e.pointerId); this.onAction('any'); };
      const off = () => { this.touch[key] = 0; el.classList.remove('on'); };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
    };
    hold('#btn-gas', 'gas'); hold('#btn-brake', 'brake'); hold('#btn-hb', 'hb');
  }

  update(dt) {
    const k = this.keys;
    const left = k.has('KeyA') || k.has('ArrowLeft'), right = k.has('KeyD') || k.has('ArrowRight');
    const target = (left ? 1 : 0) - (right ? 1 : 0);
    // keyboard steering ramps in, snaps back faster for quick flicks
    const rate = target === 0 ? 7 : Math.sign(target) !== Math.sign(this.kbSteer) && this.kbSteer !== 0 ? 9 : 4.2;
    const d = target - this.kbSteer;
    this.kbSteer += clamp(d, -rate * dt, rate * dt);

    let steer = this.kbSteer;
    let throttle = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    let brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    let hb = k.has('Space') || k.has('ShiftLeft') ? 1 : 0;

    const t = this.touch;
    if (t.steerId !== null) steer = t.steer * Math.min(1, 0.35 + Math.abs(t.steer) * 0.75) ;
    throttle = Math.max(throttle, t.gas); brake = Math.max(brake, t.brake); hb = Math.max(hb, t.hb);

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp) continue;
      const ax = gp.axes[0] || 0;
      if (Math.abs(ax) > 0.08) steer = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.08) / 0.92, 1.4);
      const rt = gp.buttons[7]?.value || 0, lt = gp.buttons[6]?.value || 0;
      throttle = Math.max(throttle, rt, gp.buttons[0]?.pressed && false ? 1 : 0);
      brake = Math.max(brake, lt);
      if (gp.buttons[0]?.pressed || gp.buttons[5]?.pressed || gp.buttons[2]?.pressed) hb = 1;
      if (gp.buttons[3]?.pressed && !this._gpY) this.onAction('reset');
      this._gpY = gp.buttons[3]?.pressed;
      if (rt > 0.2 || Math.abs(ax) > 0.3) this.onAction('any');
    }
    const s = this.state;
    s.steer = clamp(steer, -1, 1); s.throttle = throttle; s.brake = brake; s.handbrake = hb;
    return s;
  }
}
