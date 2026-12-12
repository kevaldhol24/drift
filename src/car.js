// Arcade-leaning bicycle-model car with slip-angle tyres, weight transfer and drift assists.
// World plane is X/Z. heading h: forward = (sin h, cos h), left = (cos h, -sin h). +yaw = turning left.
import { clamp, lerp, smoothstep } from './noise.js';

export const DEFAULT_TUNING = {
  mass: 1150, inertia: 1750, a: 1.22, b: 1.28, cgHeight: 0.52,
  enginePower: 98000, maxDrive: 7200, brakeForce: 13000, reverseForce: 4200, maxReverse: 9,
  handbrakeForce: 4200, handbrakeGrip: 0.42,
  muFront: 0.98, muRear: 1.04, Bf: 9.5, Br: 11.5, C: 1.38,
  drag: 0.95, rolling: 160,
  steerLow: 0.6, steerHigh: 0.16, steerMargin: 1.25, steerRate: 5.5,
  counterSteer: 0.62, maxDriftAngle: 1.0, driftBoost: 2600, spinGuard: 11,
  powerOversteer: 0.62,
};

const tyre = (alpha, D, B, C) => D * Math.sin(C * Math.atan(B * alpha));

export class CarPhysics {
  constructor(tuning = {}) {
    this.t = { ...DEFAULT_TUNING, ...tuning };
    this.x = 0; this.z = 0; this.h = 0;
    this.vx = 0; this.vz = 0; this.r = 0;
    this.steer = 0; this.ax = 0; this.ay = 0;
    this.slipRear = 0; this.slipFront = 0; this.beta = 0;
    this.wheelSpin = 0; this.speed = 0; this.fwdSpeed = 0; this.latSpeed = 0;
    this.rearSlide = 0; // 0..1, how hard the rear tyres are sliding (for fx)
  }

  reset(x, z, h) {
    this.x = x; this.z = z; this.h = h;
    this.vx = this.vz = this.r = this.steer = this.ax = this.ay = 0;
  }

  /** input: {steer -1..1 (+left), throttle 0..1, brake 0..1, handbrake 0/1}; surf: {grip, rolling} */
  step(dt, input, surf) {
    const t = this.t;
    const sh = Math.sin(this.h), ch = Math.cos(this.h);
    const fx = sh, fz = ch, lx = ch, lz = -sh;
    let u = this.vx * fx + this.vz * fz;     // forward speed
    let v = this.vx * lx + this.vz * lz;     // lateral speed (+left)
    const speed = Math.hypot(u, v);
    const L = t.a + t.b, m = t.mass, g = 9.81;
    const dir = u >= 0 ? 1 : -1;
    const uAbs = Math.max(Math.abs(u), 3.5);

    const beta = speed > 2.5 && u > 0 ? Math.atan2(v, u) : 0;
    this.beta = beta;

    // --- steering with speed falloff + automatic counter-steer toward the slide
    // full lock ~= what the front tyres can use at this speed (+ margin), so steering never feels dead or twitchy
    const limitSteer = t.steerMargin * ((L * 9.6) / Math.max(u * u, 1) + 0.2);
    const maxSteer = Math.min(t.steerLow, Math.max(t.steerHigh, limitSteer));
    let target = input.steer * maxSteer;
    if (u > 2) target += t.counterSteer * beta * smoothstep(2, 8, speed);
    target = clamp(target, -0.78, 0.78);
    const ds = target - this.steer, maxDs = t.steerRate * dt;
    this.steer += clamp(ds, -maxDs, maxDs);
    const delta = this.steer;

    // --- loads with longitudinal weight transfer
    const transfer = (t.cgHeight / L) * m * this.ax;
    const Wf = Math.max(0.25 * m * g, (m * g * t.b) / L - transfer);
    const Wr = Math.max(0.25 * m * g, (m * g * t.a) / L + transfer);

    // --- longitudinal forces
    let Fdrive = 0, FbrakeF = 0, FbrakeR = 0;
    if (input.throttle > 0 && u > -1) {
      Fdrive = input.throttle * Math.min(t.maxDrive, t.enginePower / Math.max(u, 1));
    }
    if (input.brake > 0) {
      if (u > 1) { FbrakeF = -input.brake * t.brakeForce * 0.62; FbrakeR = -input.brake * t.brakeForce * 0.38; }
      else if (u > -t.maxReverse) Fdrive -= input.brake * t.reverseForce;
    }
    if (input.throttle > 0 && u < -1) { FbrakeF = t.brakeForce * 0.6 * input.throttle; FbrakeR = t.brakeForce * 0.4 * input.throttle; }
    let muR = t.muRear * surf.grip, muF = t.muFront * surf.grip;
    if (input.handbrake) {
      FbrakeR += -dir * t.handbrakeForce * Math.min(1, speed / 3);
      muR *= t.handbrakeGrip;
    }
    let FxR = Fdrive + FbrakeR;
    const maxR = muR * Wr;
    FxR = clamp(FxR, -maxR, maxR);
    const FxF = clamp(FbrakeF, -muF * Wf, muF * Wf);
    // friction circle: drive/brake on the rear eats lateral grip (power oversteer)
    const usage = Math.abs(FxR) / maxR;
    const rearLatScale = 1 - t.powerOversteer * usage * usage * smoothstep(3, 10, speed);
    const frontLatScale = 1 - 0.5 * Math.pow(Math.abs(FxF) / (muF * Wf), 2);

    // --- lateral tyre forces from slip angles
    const alphaF = Math.atan2(v + t.a * this.r, uAbs) - delta * dir;
    const alphaR = Math.atan2(v - t.b * this.r, uAbs);
    const Fyf = -tyre(alphaF, muF * Wf * frontLatScale, t.Bf, t.C);
    const Fyr = -tyre(alphaR, muR * Wr * rearLatScale, t.Br, t.C);
    this.slipFront = alphaF; this.slipRear = alphaR;

    // --- sum forces in car frame
    const cd = Math.cos(delta), sd = Math.sin(delta);
    let Fu = FxR + FxF * cd - Fyf * sd;
    let Fv = Fyr + Fyf * cd + FxF * sd;
    const res = t.drag * speed + t.rolling * surf.rolling;
    if (speed > 0.01) { Fu -= res * (u / speed) * Math.min(speed, 1) ; Fv -= res * (v / speed) * Math.min(speed, 1); }
    // aero drag (quadratic)
    Fu -= 0.42 * speed * u; Fv -= 0.42 * speed * v;

    // drift boost: throttle while sideways pushes along the travel direction so slides keep their speed
    const slide = smoothstep(0.12, 0.5, Math.abs(beta));
    if (input.throttle > 0 && u > 3 && slide > 0) {
      const Fb = input.throttle * t.driftBoost * slide * surf.grip;
      Fu += Fb * (u / speed); Fv += Fb * (v / speed);
    }

    let torque = t.a * (Fyf * cd + FxF * sd) - t.b * Fyr;

    // --- integrate (world frame)
    const au = Fu / m, av = Fv / m;
    this.vx += (au * fx + av * lx) * dt;
    this.vz += (au * fz + av * lz) * dt;
    this.r += (torque / t.inertia) * dt;

    // spin guard: past the max drift angle, damp yaw that would rotate further
    if (beta * this.r < 0 && Math.abs(beta) > t.maxDriftAngle * 0.7) {
      const k = t.spinGuard * (input.handbrake ? 0.35 : 1) * (Math.abs(beta) - t.maxDriftAngle * 0.7);
      this.r *= Math.exp(-k * dt);
    }

    // low-speed blend to a kinematic model (no jitter while parking / starting)
    const w = 1 - smoothstep(1.5, 5, speed);
    if (w > 0) {
      const rKin = (u * Math.tan(delta)) / L;
      this.r = lerp(this.r, rKin, Math.min(1, w * 12 * dt));
      const nu = this.vx * fx + this.vz * fz, nv = this.vx * lx + this.vz * lz;
      const nv2 = nv * (1 - Math.min(1, w * 10 * dt));
      this.vx = nu * fx + nv2 * lx; this.vz = nu * fz + nv2 * lz;
      if (speed < 0.4 && input.throttle === 0 && input.brake === 0) { this.vx *= 0.9; this.vz *= 0.9; this.r *= 0.8; }
    }

    this.h += this.r * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // bookkeeping for visuals/audio
    this.ax = lerp(this.ax, au, 1 - Math.exp(-dt * 10));
    this.ay = lerp(this.ay, av + u * this.r, 1 - Math.exp(-dt * 10));
    this.speed = speed; this.fwdSpeed = u; this.latSpeed = v;
    const spin = Fdrive > 0 ? usage : 0;
    this.rearSlide = clamp(Math.max(smoothstep(0.08, 0.35, Math.abs(alphaR)) * smoothstep(2, 8, speed),
      input.handbrake && speed > 3 ? 0.8 : 0, spin > 0.95 && speed < 12 ? 0.35 : 0), 0, 1);
    this.wheelSpin = spin;
  }
}
