// Jolt Physics car: a real 4-wheel vehicle (suspension, engine, gearbox, limited-slip diff, anti-roll bars)
// with our drift layer on top (counter-steer, spin guard, drift boost, friction circle on the rear tyres).
// Exposes the same fields as CarPhysics in car.js, so the HUD, scoring, audio and fx work unchanged.
// World plane is X/Z, heading h: forward = (sin h, cos h), left = (cos h, -sin h), +yaw = turning left.
import { clamp, lerp, smoothstep } from './noise.js';
import { statsToJolt } from './carStats.js';

const LAYER_STATIC = 0, LAYER_MOVING = 1;

export const JOLT_TUNING = {
  mass: 1150, a: 1.22, b: 1.28, track: 1.56, cgHeight: 0.52, inertiaScale: 1.0,
  wheelRadius: 0.36, wheelWidth: 0.24,
  suspMin: 0.06, suspMax: 0.34, suspFreq: 1.9, suspDamping: 0.55,
  engineTorque: 380, maxRPM: 7200, diffRatio: 3.7, lsd: 1.25, lonGrip: 1.6, rearDrop: 0.05, clutch: 40, gears: [3.1, 2.05, 1.5, 1.17, 0.95],
  brakeTorque: 2400, handbrakeTorque: 3600, handbrakeGrip: 0.5,
  muFront: 1.05, muRear: 1.0, maxSteer: 0.62,
  steerLow: 0.6, steerHigh: 0.16, steerMargin: 1.25, steerRate: 5.5,
  counterSteer: 0.3, maxDriftAngle: 0.75, driftBoost: 2600, spinGuard: 16,
  powerOversteer: 0.55, powerGate: 0.1, brakeTurnGrip: 0.5, brakeKick: 3000, handbrakeKick: 4500, recover: 6, driftTurn: 1.1, driftScrub: 0.12, driftMinAngle: 0.25, driftAngleGain: 5, driftYawResp: 8, drag: 0.95, aero: 0.42, rolling: 160,
};

// map the classic per-car tuning (car.js names) onto the Jolt car
function fromClassic(t = {}) {
  const o = {};
  for (const k of ['mass', 'a', 'b', 'cgHeight', 'muFront', 'muRear', 'powerOversteer', 'counterSteer', 'maxDriftAngle', 'driftBoost', 'spinGuard']) if (k in t) o[k] = t[k];
  if (t.enginePower) o.engineTorque = JOLT_TUNING.engineTorque * (t.enginePower / 98000);
  if (t.inertia) o.inertiaScale = t.inertia / 1750;
  return o;
}

let J = null, joltIface = null, physics = null, bodies = null;
const tmp = {};

/** Load the wasm and build the static world (terrain mesh). Call once. */
export async function initJolt(terrain, { url = '../lib/jolt/jolt-physics.wasm.js' } = {}) {
  if (J) return J;
  const mod = await import(url);
  J = await mod.default();
  const settings = new J.JoltSettings();
  settings.mMaxWorkerThreads = 0;
  const objFilter = new J.ObjectLayerPairFilterTable(2);
  objFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
  objFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
  const bpi = new J.BroadPhaseLayerInterfaceTable(2, 2);
  bpi.MapObjectToBroadPhaseLayer(LAYER_STATIC, new J.BroadPhaseLayer(0));
  bpi.MapObjectToBroadPhaseLayer(LAYER_MOVING, new J.BroadPhaseLayer(1));
  settings.mObjectLayerPairFilter = objFilter;
  settings.mBroadPhaseLayerInterface = bpi;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bpi, 2, objFilter, 2);
  joltIface = new J.JoltInterface(settings);
  J.destroy(settings);
  physics = joltIface.GetPhysicsSystem();
  bodies = physics.GetBodyInterface();
  tmp.v = new J.Vec3(0, 0, 0); tmp.v2 = new J.Vec3(0, 0, 0); tmp.rv = new J.RVec3(0, 0, 0); tmp.q = new J.Quat(0, 0, 0, 1);
  tmp.up = new J.Vec3(0, 1, 0); tmp.right = new J.Vec3(1, 0, 0);
  addTerrain(terrain);
  return J;
}

function addTerrain(terrain) {
  const N = terrain.seg + 1;
  const verts = new J.VertexList(), tris = new J.IndexedTriangleList();
  const f = new J.Float3(0, 0, 0);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    f.x = terrain.ox + i * terrain.cell; f.y = terrain.h[j * N + i]; f.z = terrain.oz + j * terrain.cell;
    verts.push_back(f);
  }
  const t = new J.IndexedTriangle(0, 0, 0, 0);
  const push = (p, q, r) => { t.set_mIdx(0, p); t.set_mIdx(1, q); t.set_mIdx(2, r); tris.push_back(t); };
  for (let j = 0; j < terrain.seg; j++) for (let i = 0; i < terrain.seg; i++) {
    const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
    push(a, c, b); push(c, d, b); // same split as Terrain.heightAt, CCW seen from above
  }
  const shapeSettings = new J.MeshShapeSettings(verts, tris, new J.PhysicsMaterialList());
  const shape = shapeSettings.Create().Get();
  const bcs = new J.BodyCreationSettings(shape, new J.RVec3(0, 0, 0), new J.Quat(0, 0, 0, 1), J.EMotionType_Static, LAYER_STATIC);
  bcs.mFriction = 1.0;
  bodies.CreateAndAddBody(bcs, J.EActivation_DontActivate);
  J.destroy(bcs); J.destroy(verts); J.destroy(tris); J.destroy(f); J.destroy(t);
}

/** Static cylinders for trees and rocks (scenery colliders: {x, z, r}). */
export function addColliders(list, heightAt) {
  if (!J) return;
  const cache = new Map();
  for (const c of list) {
    const r = Math.round(c.r * 10) / 10;
    let shape = cache.get(r);
    if (!shape) { shape = new J.CylinderShapeSettings(6, Math.max(0.15, r), 0.05).Create().Get(); cache.set(r, shape); }
    const bcs = new J.BodyCreationSettings(shape, new J.RVec3(c.x, heightAt(c.x, c.z) + 3, c.z), new J.Quat(0, 0, 0, 1), J.EMotionType_Static, LAYER_STATIC);
    bcs.mFriction = 0.4; bcs.mRestitution = 0.2;
    bodies.CreateAndAddBody(bcs, J.EActivation_DontActivate);
    J.destroy(bcs);
  }
}

export class JoltCar {
  constructor(tuning = {}, terrain) {
    this.t = { ...JOLT_TUNING, ...fromClassic(tuning), ...statsToJolt(tuning.stats), ...(tuning.jolt || {}) };
    this.terrain = terrain;
    this.x = 0; this.y = 0; this.z = 0; this.h = 0; this.vx = 0; this.vz = 0; this.r = 0;
    this.steer = 0; this.ax = 0; this.ay = 0; this.beta = 0; this.speed = 0; this.fwdSpeed = 0; this.latSpeed = 0;
    this.rearSlide = 0; this.wheelSpin = 0; this.rpm = 0; this.gear = 1; this.impact = 0;
    this.quat = { x: 0, y: 0, z: 0, w: 1 };
    this.wheels = [0, 1, 2, 3].map(() => ({ susp: 0, spin: 0, steer: 0, contact: false, latSlip: 0, longSlip: 0 }));
    this.surf = { grip: 1, rolling: 1 };
    this.input = { throttle: 0, brake: 0, handbrake: 0 };
    this._build();
  }

  _build() {
    const t = this.t;
    const halfW = 0.86, halfH = 0.26, halfL = (t.a + t.b) / 2 + 0.7;
    // body origin = box centre. wheels attach at the box centre height; ground sits rideH below the origin at rest
    this.restLen = (t.suspMin + t.suspMax) / 2 + 0.065; // measured static sag
    this.rideH = this.restLen + t.wheelRadius;
    const comY = t.cgHeight - this.rideH; // centre of mass relative to the origin (negative = lower)
    const box = new J.BoxShapeSettings(new J.Vec3(halfW, halfH, halfL), 0.05);
    const shape = new J.OffsetCenterOfMassShapeSettings(new J.Vec3(0, comY, (t.b - t.a) / 2 * 0), box).Create().Get();
    const bcs = new J.BodyCreationSettings(shape, new J.RVec3(0, 2, 0), new J.Quat(0, 0, 0, 1), J.EMotionType_Dynamic, LAYER_MOVING);
    bcs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
    bcs.mMassPropertiesOverride.mMass = t.mass;
    bcs.mInertiaMultiplier = t.inertiaScale;
    bcs.mFriction = 0.3; bcs.mRestitution = 0.1;
    bcs.mAllowSleeping = false;
    bcs.mAngularDamping = 0.05; bcs.mLinearDamping = 0;
    this.body = bodies.CreateBody(bcs);
    this.id = this.body.GetID();
    bodies.AddBody(this.id, J.EActivation_Activate);
    J.destroy(bcs);

    const vs = new J.VehicleConstraintSettings();
    vs.mMaxPitchRollAngle = 1.2;
    vs.mWheels.clear();
    const hw = t.track / 2;
    const pos = [[hw, t.a], [-hw, t.a], [hw, -t.b], [-hw, -t.b]]; // FL FR RL RR (left = +X)
    pos.forEach(([x, z], i) => {
      const w = new J.WheelSettingsWV();
      const front = i < 2;
      w.mPosition = new J.Vec3(x, 0, z);
      w.mRadius = t.wheelRadius; w.mWidth = t.wheelWidth;
      w.mSuspensionMinLength = t.suspMin; w.mSuspensionMaxLength = t.suspMax;
      w.mSuspensionSpring.mFrequency = t.suspFreq; w.mSuspensionSpring.mDamping = t.suspDamping;
      w.mMaxSteerAngle = front ? t.maxSteer : 0;
      w.mMaxBrakeTorque = t.brakeTorque * (front ? 0.62 : 0.38) * 2;
      w.mMaxHandBrakeTorque = front ? 0 : t.handbrakeTorque;
      w.mAngularDamping = 0.2;
      const mu = front ? t.muFront : t.muRear;
      // lateral grip vs slip angle (degrees): a clear peak, then a gentle drop so slides stay catchable
      const lat = w.mLateralFriction; lat.Clear();
      if (front) { lat.AddPoint(0, 0); lat.AddPoint(5, 1.15 * mu); lat.AddPoint(14, 1.05 * mu); lat.AddPoint(40, 0.95 * mu); lat.AddPoint(90, 0.9 * mu); }
      else { const d = t.rearDrop; lat.AddPoint(0, 0); lat.AddPoint(5, 1.1 * mu); lat.AddPoint(12, (1.1 - 0.4 * d) * mu); lat.AddPoint(30, (1.1 - 0.75 * d) * mu); lat.AddPoint(90, (1.1 - d) * mu); }
      const lon = w.mLongitudinalFriction; lon.Clear();
      const lg = t.lonGrip * mu; lon.AddPoint(0, 0); lon.AddPoint(0.1, 1.15 * lg); lon.AddPoint(0.3, 1.05 * lg); lon.AddPoint(1, 0.9 * lg);
      vs.mWheels.push_back(w);
    });

    const cs = new J.WheeledVehicleControllerSettings();
    cs.mEngine.mMaxTorque = t.engineTorque;
    cs.mEngine.mMaxRPM = t.maxRPM; cs.mEngine.mMinRPM = 900;
    const tq = cs.mEngine.mNormalizedTorque; tq.Clear(); tq.AddPoint(0, 0.9); tq.AddPoint(0.55, 1); tq.AddPoint(1, 0.86);
    const gr = cs.mTransmission.mGearRatios; gr.clear(); for (const g of t.gears) gr.push_back(g);
    cs.mTransmission.mMode = J.ETransmissionMode_Auto;
    cs.mTransmission.mShiftUpRPM = t.maxRPM * 0.88; cs.mTransmission.mShiftDownRPM = t.maxRPM * 0.42;
    cs.mTransmission.mClutchStrength = t.clutch;
    cs.mTransmission.mSwitchTime = 0.18;
    cs.mDifferentials.clear();
    const rear = new J.VehicleDifferentialSettings();
    rear.mLeftWheel = 2; rear.mRightWheel = 3; rear.mDifferentialRatio = t.diffRatio;
    rear.mLimitedSlipRatio = t.lsd; rear.mEngineTorqueRatio = 1;
    cs.mDifferentials.push_back(rear);
    vs.mController = cs;
    vs.mAntiRollBars.clear();
    for (const [l, r, k] of [[0, 1, 1200], [2, 3, 900]]) {
      const bar = new J.VehicleAntiRollBar(); bar.mLeftWheel = l; bar.mRightWheel = r; bar.mStiffness = k; vs.mAntiRollBars.push_back(bar);
    }

    this.constraint = new J.VehicleConstraint(this.body, vs);
    this.constraint.SetVehicleCollisionTester(new J.VehicleCollisionTesterCastCylinder(LAYER_MOVING, 0.05));
    physics.AddConstraint(this.constraint);
    this.stepListener = new J.VehicleConstraintStepListener(this.constraint);
    physics.AddStepListener(this.stepListener);
    this.controller = J.castObject(this.constraint.GetController(), J.WheeledVehicleController);
    this.wheelObjs = [0, 1, 2, 3].map((i) => J.castObject(this.constraint.GetWheel(i), J.WheelWV));

    // tyre impulse hook: surface grip, friction circle on the driven rear tyres, and handbrake grip loss
    const cb = new J.WheeledVehicleControllerCallbacksJS();
    cb.OnTireMaxImpulseCallback = (i, resPtr, suspImp, lonF, latF, lonSlip, latSlip) => {
      const res = J.wrapPointer(resPtr, J.TireMaxImpulseCallbackResult);
      const g = this.surf.grip;
      let lat = latF * g, lon = lonF * g;
      if (i >= 2) {
        // wheel spin eats side grip, but mostly once the car is already sliding: throttle holds a drift
        // instead of starting one in every normal corner
        const usage = clamp(Math.abs(lonSlip) / 0.18, 0, 1) * Math.min(1, this.input.throttle * 1.5);
        const gate = t.powerGate + (1 - t.powerGate) * smoothstep(0.08, 0.3, Math.abs(this.beta));
        lat *= 1 - t.powerOversteer * gate * usage * usage * smoothstep(3, 10, this.speed);
        if (this.input.handbrake) lat *= t.handbrakeGrip;
        else if (this.input.brake > 0 && this.fwdSpeed > 5) lat *= t.brakeTurnGrip; // brake + turn loosens the rear
      }
      res.mLongitudinalImpulse = lon * suspImp;
      res.mLateralImpulse = lat * suspImp;
    };
    cb.SetWheeledVehicleController(this.controller);
    this.callbacks = cb;
  }

  dispose() {
    physics.RemoveStepListener(this.stepListener);
    physics.RemoveConstraint(this.constraint);
    bodies.RemoveBody(this.id);
    bodies.DestroyBody(this.id);
  }

  reset(x, z, h) {
    const y = this.terrain.heightAt(x, z) + this.rideH + 0.05;
    tmp.rv.Set(x, y, z);
    const q = J.Quat.prototype.sRotation(tmp.up, h);
    tmp.v.Set(0, 0, 0);
    bodies.SetPositionRotationAndVelocity(this.id, tmp.rv, q, tmp.v, tmp.v);
    this.controller.SetDriverInput(0, 0, 0, 0);
    this.steer = 0; this.ax = this.ay = 0;
    this._read();
  }

  /** Copy state into the plain fields; values the copy needs (steer etc) are kept by step() */
  _read() {
    const p = this.body.GetPosition(), q = this.body.GetRotation();
    this.x = p.GetX(); this.y = p.GetY(); this.z = p.GetZ();
    this.quat.x = q.GetX(); this.quat.y = q.GetY(); this.quat.z = q.GetZ(); this.quat.w = q.GetW();
    // forward = rotate +Z by q
    const { x: qx, y: qy, z: qz, w: qw } = this.quat;
    const fx = 2 * (qx * qz + qw * qy), fz = 1 - 2 * (qx * qx + qy * qy);
    this.h = Math.atan2(fx, fz);
    const v = this.body.GetLinearVelocity(), w = this.body.GetAngularVelocity();
    this.vx = v.GetX(); this.vz = v.GetZ(); this.vy = v.GetY(); this.r = w.GetY();
  }

  /** input: {steer -1..1 (+left), throttle 0..1, brake 0..1, handbrake 0/1}; surf: {grip, rolling} */
  step(dt, input, surf) {
    const t = this.t;
    this.surf = surf; this.input = input;
    const sh = Math.sin(this.h), ch = Math.cos(this.h);
    const u = this.vx * sh + this.vz * ch, v = this.vx * ch - this.vz * sh;
    const speed = Math.hypot(this.vx, this.vz);
    const beta = speed > 2.5 && u > 0 ? Math.atan2(v, u) : 0;
    const L = t.a + t.b;

    // steering: same speed falloff + counter-steer assist as the classic car
    const limitSteer = t.steerMargin * ((L * 9.6) / Math.max(u * u, 1) + 0.2);
    const maxSteer = Math.min(t.steerLow, Math.max(t.steerHigh, limitSteer));
    let target = input.steer * maxSteer;
    if (u > 2) target += t.counterSteer * beta * smoothstep(2, 8, speed);
    target = clamp(target, -t.maxSteer, t.maxSteer);
    const maxDs = t.steerRate * dt;
    this.steer += clamp(target - this.steer, -maxDs, maxDs);

    // driver input: S brakes while rolling forward, then reverses
    let fwd = 0, brake = 0;
    if (input.throttle > 0) { if (u < -1) brake = input.throttle; else fwd = input.throttle; }
    if (input.brake > 0) { if (u > 1) brake = Math.max(brake, input.brake); else fwd = -input.brake; }
    this.controller.SetDriverInput(fwd, -this.steer / t.maxSteer, brake, input.handbrake ? 1 : 0);

    // forces in the ground plane: drag, rolling resistance, drift boost
    let Fx = 0, Fz = 0;
    if (speed > 0.01) {
      const k = (t.drag * speed + t.rolling * (surf.rolling - 1)) * Math.min(speed, 1) / speed + t.aero * speed;
      Fx -= k * this.vx; Fz -= k * this.vz;
    }
    const slide = smoothstep(0.12, 0.5, Math.abs(beta));
    if (input.throttle > 0 && u > 3 && slide > 0) {
      const Fb = input.throttle * t.driftBoost * slide * surf.grip;
      Fx += Fb * this.vx / speed; Fz += Fb * this.vz / speed;
    }
    tmp.v.Set(Fx, 0, Fz);
    bodies.AddForce(this.id, tmp.v, J.EActivation_Activate);
    // brake + turn at speed kicks the tail out (arcade brake drift)
    if (input.brake > 0 && u > 8 && !input.handbrake && Math.abs(input.steer) > 0.2) {
      tmp.v.Set(0, t.brakeKick * input.steer * input.brake * smoothstep(8, 16, u), 0);
      bodies.AddTorque(this.id, tmp.v, J.EActivation_Activate);
    }
    // handbrake + steer swings the tail out
    if (input.handbrake && u > 6 && Math.abs(input.steer) > 0.2 && Math.abs(beta) < t.maxDriftAngle) {
      tmp.v.Set(0, t.handbrakeKick * input.steer * smoothstep(6, 14, u), 0);
      bodies.AddTorque(this.id, tmp.v, J.EActivation_Activate);
    }

    const pvx = this.vx, pvz = this.vz;
    joltIface.Step(dt, 1);
    this._read();

    // spin guard: past the max drift angle, damp yaw that would rotate further
    let r = this.r;
    if (beta * r < 0 && Math.abs(beta) > t.maxDriftAngle * 0.7) {
      const k = t.spinGuard * (input.handbrake ? 0.35 : 1) * (Math.abs(beta) - t.maxDriftAngle * 0.7);
      r *= Math.exp(-k * dt);
    }
    // off the throttle (and no handbrake) the car straightens itself: drifts end when you lift
    // same when you stop steering into the turn, so holding the gas alone (keyboard) doesn't drift forever
    const into = -Math.sign(beta) * input.steer;
    const lift = input.handbrake ? 0 : Math.max(1 - Math.min(1, input.throttle * 1.6), 1 - smoothstep(0.05, 0.4, into));
    if (lift > 0 && Math.abs(beta) > 0.03) r += t.recover * lift * beta * dt;
    if (r !== this.r) {
      const w = this.body.GetAngularVelocity();
      this.r = r;
      tmp.v2.Set(w.GetX(), r, w.GetZ());
      bodies.SetAngularVelocity(this.id, tmp.v2);
    }

    // ---- arcade drift layer ----
    // While sliding, (1) bend the direction of travel toward where the nose points, keeping most of the
    // speed, so a drift carries the car around the corner; (2) steer the drift angle: steering into the
    // turn holds a big angle, centring the wheel shrinks it, counter-steering or lifting ends the drift.
    if (t.driftTurn > 0 && u > 4 && !this.airborne) {
      const sh2 = Math.sin(this.h), ch2 = Math.cos(this.h);
      const vb = Math.atan2(this.vx * ch2 - this.vz * sh2, this.vx * sh2 + this.vz * ch2); // live slip angle
      const k = smoothstep(0.06, 0.25, Math.abs(vb)) * surf.grip;
      if (k > 0) {
        const turn = -Math.sign(vb);                  // +1 = drifting through a left turn
        const into = turn * input.steer;              // -1..1, >0 = steering into the turn
        const gas = input.throttle;
        // travel direction follows the nose
        const rate = t.driftTurn * k * (0.45 + 0.55 * gas);
        const a = turn * Math.min(Math.abs(vb), rate * dt);
        const ca = Math.cos(a), sa = Math.sin(a), keep = 1 - t.driftScrub * k * dt;
        const nvx = (this.vx * ca + this.vz * sa) * keep, nvz = (-this.vx * sa + this.vz * ca) * keep;
        const lv = this.body.GetLinearVelocity();
        tmp.v.Set(nvx, lv.GetY(), nvz);
        bodies.SetLinearVelocity(this.id, tmp.v);
        this.vx = nvx; this.vz = nvz;
        // drift angle control (handbrake lets the car rotate freely)
        if (!input.handbrake) {
          let target = into > 0.1 ? lerp(t.driftMinAngle, t.maxDriftAngle, clamp((into - 0.1) / 0.9, 0, 1)) : 0; // centred wheel = straighten
          target *= smoothstep(0.1, 0.6, gas);        // off the gas: straighten up
          const want = turn * (rate + t.driftAngleGain * (target - Math.abs(vb)));
          const w = this.body.GetAngularVelocity();
          const r2 = this.r + (want - this.r) * (1 - Math.exp(-t.driftYawResp * k * dt));
          tmp.v2.Set(w.GetX(), r2, w.GetZ());
          bodies.SetAngularVelocity(this.id, tmp.v2);
          this.r = r2;
        }
      }
    }

    // bookkeeping for visuals/audio/scoring
    const nsh = Math.sin(this.h), nch = Math.cos(this.h);
    const nu = this.vx * nsh + this.vz * nch, nv = this.vx * nch - this.vz * nsh;
    const dvx = (this.vx - pvx) / dt, dvz = (this.vz - pvz) / dt;
    const au = dvx * nsh + dvz * nch, av = dvx * nch - dvz * nsh;
    this.impact = Math.hypot(dvx, dvz) * dt > 1.2 ? Math.hypot(this.vx - pvx, this.vz - pvz) : 0;
    this.ax = lerp(this.ax, au, 1 - Math.exp(-dt * 10));
    this.ay = lerp(this.ay, av, 1 - Math.exp(-dt * 10));
    this.speed = Math.hypot(this.vx, this.vz); this.fwdSpeed = nu; this.latSpeed = nv;
    this.beta = this.speed > 2.5 && nu > 0 ? Math.atan2(nv, nu) : 0;

    let slipR = 0, spin = 0, airborne = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheelObjs[i], s = this.wheels[i];
      s.contact = w.HasContact();
      s.susp = w.GetSuspensionLength();
      s.spin = w.GetAngularVelocity();
      s.steer = w.GetSteerAngle();
      s.latSlip = s.contact ? w.mLateralSlip : 0;
      s.longSlip = s.contact ? w.mLongitudinalSlip : 0;
      if (!s.contact) airborne++;
      if (i >= 2) { slipR = Math.max(slipR, Math.abs(s.latSlip)); spin = Math.max(spin, Math.abs(s.longSlip)); }
    }
    this.airborne = airborne === 4;
    this.wheelSpin = input.throttle > 0 ? smoothstep(0.1, 0.45, spin) : 0;
    this.rearSlide = clamp(Math.max(smoothstep(0.08, 0.35, slipR) * smoothstep(2, 8, this.speed),
      input.handbrake && this.speed > 3 ? 0.8 : 0, this.wheelSpin > 0.5 && this.speed < 14 ? 0.35 : 0), 0, 1) * (this.airborne ? 0 : 1);
    this.rpm = this.controller.GetEngine().GetCurrentRPM();
    this.gear = this.controller.GetTransmission().GetCurrentGear();
  }
}
