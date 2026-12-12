import * as THREE from 'three';
import { Track, Terrain, buildRoad, HALF_WIDTH as HW } from './track.js';
import { CarPhysics } from './car.js';
import { initJolt, addColliders, JoltCar } from './joltCar.js';
import { CARS, loadCar } from './carModel.js';
import { Input } from './input.js';
import { Dust, SkidMarks } from './fx.js';
import { CarAudio } from './audio.js';
import { Scenery } from './scenery.js';
import { clamp, lerp, smoothstep } from './noise.js';
import { FlatGround, buildMarkers } from './plain.js';

const $ = (s) => document.querySelector(s);
const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
document.body.classList.toggle('touch', mobile);
const params = new URLSearchParams(location.search);
// ?physics=jolt switches to the Jolt Physics vehicle (real suspension, drivetrain, 3D terrain contact)
// ?world=plain swaps the island for a flat test ground (Jolt physics unless ?physics=classic)
const PLAIN = params.get('world') === 'plain';
let JOLT = params.get('physics') === 'jolt' || (PLAIN && params.get('physics') !== 'classic');
document.body.classList.toggle('jolt', JOLT);

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: !mobile, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
$('#app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const FOG = new THREE.Color('#bfe3ef');
scene.fog = new THREE.Fog(FOG, 90, mobile ? 380 : 520);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.3, 1600);

scene.add(new THREE.HemisphereLight('#dff3ff', '#7a6a45', 1.5));
const sun = new THREE.DirectionalLight('#fff1d6', 2.6);
const SUN_DIR = new THREE.Vector3(-0.55, 0.75, 0.35).normalize();
sun.castShadow = true;
const SH = 45;
sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 220 });
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

// sky dome
{
  const geo = new THREE.SphereGeometry(1400, 24, 12);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color('#4aa3e0') }, horizon: { value: FOG }, sunDir: { value: SUN_DIR } },
    vertexShader: 'varying vec3 vP; void main(){ vP=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; varying vec3 vP;
      void main(){ float h=clamp(vP.y,0.0,1.0); vec3 c=mix(horizon,top,pow(h,0.55));
      float s=max(dot(normalize(vP),sunDir),0.0); c+=vec3(1.0,0.9,0.7)*(pow(s,600.0)*2.0+pow(s,12.0)*0.18);
      gl_FragColor=vec4(c,1.0); }`,
  });
  const sky = new THREE.Mesh(geo, mat); sky.renderOrder = -1; sky.frustumCulled = false;
  scene.add(sky);
  scene.userData.sky = sky;
}

// ---------- world ----------
const track = new Track();
const terrain = PLAIN ? new FlatGround() : new Terrain(track);
scene.add(terrain.buildMesh());
if (PLAIN) scene.add(buildMarkers());
else {
  const { road, startLine } = buildRoad(track);
  scene.add(road, startLine);
}
if (!PLAIN) {
  const water = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshLambertMaterial({ color: '#2aa6c4', transparent: true, opacity: 0.88 }));
  water.rotation.x = -Math.PI / 2; water.position.set(track.center.x, -1.1, track.center.y);
  scene.add(water);
}
const scenery = PLAIN ? { colliders: [], query: (x, z, out = []) => { out.length = 0; return out; }, update() {} }
  : new Scenery(scene, track, terrain, { mobile, shadows: !mobile });
const sceneryReady = PLAIN ? Promise.resolve() : scenery.build();

const dust = new Dust(scene, mobile ? 260 : 420);
const skids = new SkidMarks(scene, mobile ? 600 : 1000);
const input = new Input();
input.bindTouch(document.body);
const audio = new CarAudio();

// ---------- car ----------
let carIndex = clamp(parseInt(localStorage.getItem('drift.car') || '0', 10) || 0, 0, CARS.length - 1);
let car = new CarPhysics(CARS[carIndex].tune);
let joltReady = null;
const makeCar = (def) => (JOLT ? new JoltCar(def.tune, terrain) : new CarPhysics(def.tune));
const carRoot = new THREE.Group(); scene.add(carRoot);
const carBody = new THREE.Group(); carRoot.add(carBody);
let carModel = null;
const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 4.8), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.28, depthWrite: false }));
blob.rotation.x = -Math.PI / 2; blob.position.y = 0.04; carRoot.add(blob);

async function setCar(i) {
  carIndex = i; localStorage.setItem('drift.car', String(i));
  document.querySelectorAll('.car-btn').forEach((b, k) => b.classList.toggle('sel', k === i));
  const st = CARS[i].tune.stats;
  if (st && $('#car-stats')) $('#car-stats').innerHTML = Object.entries(st).map(([k, v]) => `<span>${k}</span><i style="--v:${v * 10}%"></i>`).join('');
  const def = CARS[i];
  const model = await loadCar(def);
  if (carIndex !== i) return;
  if (carModel) carBody.remove(carModel);
  carModel = model; carBody.add(model);
  if (JOLT) {
    await joltReady;
    const { x, z, h } = car;
    if (car.dispose) car.dispose();
    car = makeCar(def); car.reset(x, z, h);
  } else {
    const keep = { x: car.x, z: car.z, h: car.h, vx: car.vx, vz: car.vz, r: car.r };
    car = makeCar(def); Object.assign(car, keep);
  }
  if (params.has('debug')) $('#debug').textContent = `car=${def.id} src=${model.userData.source} wheels=${model.userData.wheels.length} names=${(model.userData.wheelNames || []).slice(0, 8).join(',')}`;
}

function resetCar(atIndex) {
  if (PLAIN) {
    if (atIndex === 0) car.reset(0, 0, 0); else car.reset(car.x, car.z, car.h);
    skids.break(); bankDrift(false); return;
  }
  const q = track.nearest(car.x, car.z);
  const i = atIndex ?? q.i;
  car.reset(track.px[i], track.pz[i], track.heading(i));
  skids.break();
  bankDrift(false);
}

// ---------- game state ----------
const state = {
  started: false, paused: false, camMode: 0,
  lap: 0, lapStart: 0, best: parseFloat(localStorage.getItem('drift.best') || '0') || 0,
  lastIdx: 0, progress: 0, lapValid: false,
  total: 0, drift: 0, combo: 1, driftTime: 0, driftIdle: 0, offroadTime: 0,
  bestDrift: parseFloat(localStorage.getItem('drift.bestDrift') || '0') || 0,
  time: 0, shake: 0,
};

function bankDrift(keep = true) {
  if (state.drift > 0) {
    if (keep) {
      const pts = Math.round(state.drift * state.combo);
      state.total += pts;
      flash(`+${pts.toLocaleString()}`, 'good');
      if (pts > state.bestDrift) { state.bestDrift = pts; localStorage.setItem('drift.bestDrift', String(pts)); }
    } else if (state.drift > 50) flash('DRIFT LOST', 'bad');
  }
  state.drift = 0; state.combo = 1; state.driftTime = 0;
}

let flashTimer = 0;
function flash(text, cls) {
  const el = $('#flash'); el.textContent = text; el.className = 'show ' + cls; flashTimer = 1.4;
}

input.onAction = (a) => {
  if (a === 'any') { audio.start(); if (!state.started && !$('#menu').classList.contains('hidden') && startReady) startGame(); return; }
  if (a === 'reset') resetCar();
  if (a === 'camera') state.camMode = (state.camMode + 1) % 3;
  if (a === 'mute') { audio.setMuted(!audio.muted); syncMute(); }
  if (a === 'fps') $('#fps').classList.toggle('hidden');
  if (a === 'pause' && state.started) togglePause();
};

function syncMute() { $('#btn-mute').textContent = audio.muted ? '🔇' : '🔊'; }
syncMute();
$('#btn-mute').addEventListener('click', () => { audio.start(); audio.setMuted(!audio.muted); syncMute(); });
$('#btn-reset').addEventListener('click', () => resetCar());
$('#btn-cam').addEventListener('click', () => (state.camMode = (state.camMode + 1) % 3));
$('#btn-pause').addEventListener('click', () => togglePause());

function togglePause() {
  state.paused = !state.paused;
  $('#menu').classList.toggle('hidden', !state.paused);
  $('#play').textContent = state.paused ? 'Resume' : 'Drive';
}

// car picker
const picker = $('#cars');
CARS.forEach((c, i) => {
  const b = document.createElement('button'); b.className = 'car-btn'; b.textContent = c.name;
  b.addEventListener('click', (e) => { e.stopPropagation(); setCar(i); });
  picker.appendChild(b);
});
{ const d = document.createElement('div'); d.id = 'car-stats'; picker.after(d); }

{
  const a = document.createElement('a'); a.id = 'physics-toggle';
  const p = new URLSearchParams(location.search);
  if (JOLT) { if (PLAIN) p.set('physics', 'classic'); else p.delete('physics'); }
  else if (PLAIN) p.delete('physics'); else p.set('physics', 'jolt');
  a.href = location.pathname + (p.toString() ? '?' + p : '');
  a.textContent = JOLT ? 'Physics: Jolt (beta) · switch to classic' : 'Physics: classic · try Jolt (beta)';
  a.addEventListener('click', (e) => e.stopPropagation());
  const w = document.createElement('a'); w.id = 'world-toggle'; w.className = 'menu-link';
  const pw = new URLSearchParams(location.search);
  if (PLAIN) pw.delete('world'); else { pw.set('world', 'plain'); pw.delete('physics'); }
  w.href = location.pathname + (pw.toString() ? '?' + pw : '');
  w.textContent = PLAIN ? 'World: flat test ground · back to the island' : 'World: island · try the flat test ground';
  w.addEventListener('click', (e) => e.stopPropagation());
  a.className = 'menu-link';
  picker.after(a, w);
}

let startReady = false;
function startGame() {
  audio.start();
  $('#menu').classList.add('hidden');
  if (!state.started) {
    state.started = true; state.lapStart = state.time; state.lap = 1; state.lapValid = false;
  }
  state.paused = false;
}
$('#play').addEventListener('click', (e) => { e.stopPropagation(); startGame(); });

// ---------- camera ----------
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), tmpV = new THREE.Vector3();
let camDir = 0;
function updateCamera(dt, y) {
  const fwd = car.h;
  const velH = Math.atan2(car.vx, car.vz);
  let blend = car.speed > 3 && car.fwdSpeed > 0 ? smoothstep(3, 12, car.speed) * 0.55 : 0;
  let target = fwd + angDiff(velH, fwd) * blend;
  if (car.fwdSpeed < -2) target = fwd;
  camDir += angDiff(target, camDir) * (1 - Math.exp(-dt * 4.5));
  const modes = [
    { dist: 7.6, height: 3.1, look: 1.15, fov: 62 },
    { dist: 11.5, height: 4.6, look: 1.2, fov: 58 },
    { dist: -0.2, height: 1.25, look: 1.1, fov: 74 },
  ];
  const m = modes[state.camMode];
  const sp = clamp(car.speed / 40, 0, 1);
  const dist = m.dist + (m.dist > 0 ? sp * 1.6 : 0);
  const tx = car.x - Math.sin(camDir) * dist, tz = car.z - Math.cos(camDir) * dist;
  let ty = y + m.height + (m.dist > 0 ? sp * 0.4 : 0);
  ty = Math.max(ty, terrain.heightAt(tx, tz) + 1.2);
  tmpV.set(tx, ty, tz);
  if (state.camMode === 2) {
    camPos.copy(tmpV);
    camLook.set(car.x + Math.sin(car.h) * 10, y + 1.0, car.z + Math.cos(car.h) * 10);
  } else {
    const k = 1 - Math.exp(-dt * 7);
    camPos.lerp(tmpV, k);
    camLook.lerp(tmpV.set(car.x + Math.sin(camDir) * 2.5, y + m.look, car.z + Math.cos(camDir) * 2.5), 1 - Math.exp(-dt * 12));
  }
  camera.position.copy(camPos);
  if (state.shake > 0) {
    camera.position.x += (Math.random() - 0.5) * state.shake; camera.position.y += (Math.random() - 0.5) * state.shake;
    state.shake = Math.max(0, state.shake - dt * 2.5);
  }
  camera.lookAt(camLook);
  const fov = m.fov + sp * 10 + Math.abs(car.beta) * 4;
  camera.fov += (fov - camera.fov) * (1 - Math.exp(-dt * 3));
  camera.updateProjectionMatrix();
}
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

// ---------- collisions ----------
const near = [];
function collide() {
  if (JOLT) {
    if (car.impact > 3) { state.shake = Math.min(0.5, car.impact * 0.03); audio.thump(car.impact / 12); bankDrift(false); }
    return;
  }
  const sh = Math.sin(car.h), ch = Math.cos(car.h);
  let hit = 0;
  for (const off of [-1.45, 0, 1.45]) {
    const cx = car.x + sh * off, cz = car.z + ch * off;
    scenery.query(cx, cz, near);
    for (const c of near) {
      const dx = cx - c.x, dz = cz - c.z, d = Math.hypot(dx, dz), R = c.r + 0.95;
      if (d >= R || d < 1e-4) continue;
      const nx = dx / d, nz = dz / d, pen = R - d;
      car.x += nx * pen; car.z += nz * pen;
      const vn = car.vx * nx + car.vz * nz;
      if (vn < 0) {
        car.vx -= 1.35 * vn * nx; car.vz -= 1.35 * vn * nz;
        car.vx *= 0.82; car.vz *= 0.82;
        car.r += off * vn * 0.12 * (nx * ch - nz * sh);
        hit = Math.max(hit, -vn);
      }
    }
  }
  if (hit > 3) {
    state.shake = Math.min(0.5, hit * 0.03); audio.thump(hit / 12);
    bankDrift(false);
  }
}

// ---------- visuals per frame ----------
const q = {};
let carY = 0, pitch = 0, roll = 0, pitchV = 0, rollV = 0, wheelRot = 0;
const _q = new THREE.Quaternion(), _off = new THREE.Vector3();
function updateCarVisualJolt(dt) {
  // the physics body carries real pitch, roll and suspension: place the model at the body, ground offset below it
  _q.set(car.quat.x, car.quat.y, car.quat.z, car.quat.w);
  _off.set(0, -car.rideH, 0).applyQuaternion(_q);
  carRoot.position.set(car.x + _off.x, car.y + _off.y, car.z + _off.z);
  carRoot.quaternion.copy(_q);
  carBody.rotation.set(0, 0, 0); carBody.position.y = 0;
  carY = carRoot.position.y;
  if (carModel) {
    for (const w of carModel.userData.wheels) {
      const i = (w.front ? 0 : 2) + (w.x >= 0 ? 0 : 1), jw = car.wheels[i];
      if (w.baseY === undefined) w.baseY = w.pivot.position.y;
      w.pivot.position.y = w.baseY + (car.restLen - jw.susp);
      if (w.front) w.pivot.rotation.y = jw.steer;
      w.spin.rotation.x += jw.spin * dt * (0.36 / w.radius);
    }
  }
}
function updateCarVisual(dt, onRoad) {
  if (JOLT && car.quat) return updateCarVisualJolt(dt);
  const sh = Math.sin(car.h), ch = Math.cos(car.h);
  const hF = terrain.heightAt(car.x + sh * 1.3, car.z + ch * 1.3), hB = terrain.heightAt(car.x - sh * 1.3, car.z - ch * 1.3);
  const hL = terrain.heightAt(car.x + ch * 0.8, car.z - sh * 0.8), hR = terrain.heightAt(car.x - ch * 0.8, car.z + sh * 0.8);
  const ground = Math.max(0.03, (hF + hB + hL + hR) / 4);
  carY += (ground - carY) * (1 - Math.exp(-dt * 18));
  // body pitch/roll springs driven by accelerations + terrain
  const tPitch = -car.ax * 0.006;
  const tRoll = car.ay * 0.0085;
  pitchV += ((tPitch - pitch) * 90 - pitchV * 11) * dt; pitch += pitchV * dt;
  rollV += ((clamp(tRoll, -0.12, 0.12) - roll) * 80 - rollV * 9) * dt; roll += rollV * dt;
  const bump = onRoad ? 0 : (Math.random() - 0.5) * 0.02 * Math.min(1, car.speed / 10);
  carRoot.position.set(car.x, carY, car.z);
  carRoot.rotation.set(0, car.h, 0);
  carBody.rotation.set(pitch, 0, roll, 'YXZ');
  carBody.position.y = bump;
  // align whole car to slope (approx)
  carRoot.rotation.x = Math.atan2(hB - hF, 2.6) * 0.9;
  carRoot.rotation.z = Math.atan2(hL - hR, 1.6) * 0.9;
  carRoot.rotation.order = 'YXZ';

  if (carModel) {
    wheelRot += (car.fwdSpeed / 0.36 + car.wheelSpin * 25) * dt;
    frontRot += (car.fwdSpeed / 0.36) * dt;
    for (const w of carModel.userData.wheels) {
      if (w.front) w.pivot.rotation.y = car.steer;
      w.spin.rotation.x = (w.front ? frontRot : wheelRot) * (0.36 / w.radius);
    }
  }
}
let frontRot = 0;

function emitFx(dt, onRoad) {
  const sh = Math.sin(car.h), ch = Math.cos(car.h);
  const s = car.rearSlide;
  const r = onRoad ? 0.78 : 0.7, g = onRoad ? 0.66 : 0.66, b = onRoad ? 0.5 : 0.52;
  for (const [k, side] of [[0, 1], [1, -1]]) {
    const wx = car.x - sh * 1.25 + ch * 0.78 * side, wz = car.z - ch * 1.25 - sh * 0.78 * side;
    const wy = terrain.heightAt(wx, wz);
    skids.add(k, wx, Math.max(wy, 0.03) + 0.025, wz, ch, -sh, onRoad ? s : s * 0.6);
    const rate = (s * 70 + (car.speed > 6 && !onRoad ? 14 : 0) + (car.speed > 20 && onRoad ? 4 : 0)) * dt;
    let n = Math.floor(rate) + (Math.random() < rate % 1 ? 1 : 0);
    while (n-- > 0) {
      const spread = 1.2;
      dust.emit(wx + (Math.random() - 0.5) * 0.4, Math.max(wy, 0) + 0.25, wz + (Math.random() - 0.5) * 0.4,
        car.vx * 0.25 + (Math.random() - 0.5) * spread + ch * side * s * 1.5, 0.6 + Math.random() * 0.9, car.vz * 0.25 + (Math.random() - 0.5) * spread - sh * side * s * 1.5,
        0.9 + s * 1.4, 1.1 + Math.random() * 1.2, r, g, b);
    }
  }
}

// ---------- HUD ----------
const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(2).padStart(5, '0')}`; };
function updateHud() {
  $('#speed').textContent = Math.round(car.speed * 3.6);
  $('#total').textContent = state.total.toLocaleString();
  $('#lap').textContent = PLAIN ? 'TEST GROUND' : state.started ? `LAP ${state.lap}` : 'LAP -';
  $('#time').textContent = state.started ? fmt(state.time - state.lapStart) : '0:00.00';
  $('#best').textContent = state.best ? fmt(state.best) : '--';
  const d = $('#drift');
  if (state.drift > 0) {
    d.classList.add('on');
    $('#drift-pts').textContent = Math.round(state.drift).toLocaleString();
    $('#drift-x').textContent = `x${state.combo}`;
    $('#drift-ang').style.width = clamp(Math.abs(car.beta) / 1.0, 0, 1) * 100 + '%';
  } else d.classList.remove('on');
}

// ---------- main loop ----------
const FIXED = 1 / 120;
const debugOn = params.has('debug');
let acc = 0, last = performance.now(), fpsAcc = 0, fpsN = 0;
const surf = { grip: 1, rolling: 1 };
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.05, (now - last) / 1000); last = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { $('#fps').textContent = Math.round(fpsN / fpsAcc) + ' fps'; fpsAcc = 0; fpsN = 0; }
  if (state.paused) { renderer.render(scene, camera); return; }
  state.time += dt;

  const inp = input.update(dt);
  const ctrl = state.started ? inp : { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  track.nearest(car.x, car.z, q);
  const onRoad = PLAIN || q.d < HW + 0.6;
  surf.grip = onRoad ? 1 : lerp(0.82, 0.7, smoothstep(HW, HW + 6, q.d));
  surf.rolling = onRoad ? 1 : 6;
  acc += dt;
  while (acc >= FIXED) { car.step(FIXED, ctrl, surf); collide(); acc -= FIXED; }

  // sea / way off track -> reset
  if (terrain.heightAt(car.x, car.z) < -0.9) { flash('SPLASH!', 'bad'); resetCar(); }
  // Jolt car can roll over: put it back on its wheels after a moment upside down
  if (JOLT && car.quat) {
    const upY = 1 - 2 * (car.quat.x * car.quat.x + car.quat.z * car.quat.z);
    state.flipTime = upY < 0.3 ? (state.flipTime || 0) + dt : 0;
    if (state.flipTime > 1.5) { state.flipTime = 0; resetCar(); }
  }

  // lap progress
  if (!PLAIN) {
  const di = q.i - state.lastIdx;
  if (Math.abs(di) < track.n / 2) state.progress += di;
  else state.progress += di > 0 ? di - track.n : di + track.n; // wrapped
  state.lastIdx = q.i;
  if (state.progress >= track.n) {
    state.progress -= track.n;
    if (state.started) {
      const lt = state.time - state.lapStart;
      if (state.lapValid || state.lap > 1) {
        if (!state.best || lt < state.best) { state.best = lt; localStorage.setItem('drift.best', String(lt)); flash(`BEST LAP ${fmt(lt)}`, 'good'); }
        else flash(`LAP ${fmt(lt)}`, 'good');
      }
      state.lap++; state.lapStart = state.time; state.lapValid = true;
    }
  } else if (state.progress < -40) state.progress = -40;
  }

  // drift scoring
  const drifting = state.started && car.fwdSpeed > 6 && Math.abs(car.beta) > 0.2;
  if (!onRoad) state.offroadTime += dt; else state.offroadTime = 0;
  if (drifting && state.offroadTime < 0.6) {
    state.drift += dt * car.speed * Math.abs(car.beta) * 9;
    state.driftTime += dt; state.driftIdle = 0;
    state.combo = Math.min(5, 1 + Math.floor(state.driftTime / 1.6));
  } else if (state.drift > 0) {
    state.driftIdle += dt;
    if (state.offroadTime > 0.6) bankDrift(false);
    else if (state.driftIdle > 1.1) bankDrift(true);
  }

  updateCarVisual(dt, onRoad);
  emitFx(dt, onRoad);
  dust.update(dt); skids.update();
  scenery.update(state.time);
  audio.update(dt, car, ctrl.throttle, onRoad);
  updateCamera(dt, carY);

  sun.position.set(car.x + SUN_DIR.x * 100, carY + SUN_DIR.y * 100, car.z + SUN_DIR.z * 100);
  sun.target.position.set(car.x, carY, car.z);
  scene.userData.sky.position.copy(camera.position);
  dust.mat.uniforms.fogColor.value.copy(scene.fog.color); dust.mat.uniforms.fogNear.value = scene.fog.near; dust.mat.uniforms.fogFar.value = scene.fog.far;
  dust.mat.uniforms.scale.value = innerHeight * 0.9;

  if (flashTimer > 0) { flashTimer -= dt; if (flashTimer <= 0) $('#flash').className = ''; }
  updateHud();
  if (debugOn && JOLT && car.rpm !== undefined) $('#debug').textContent = `jolt rpm=${Math.round(car.rpm)} gear=${car.gear} beta=${Math.round(car.beta * 57.3)}° slip=${car.wheels.map((w) => w.latSlip.toFixed(2)).join(',')}`;
  renderer.render(scene, camera);
}

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

// boot
resetCar(0);
state.lastIdx = 0;
camDir = car.h;
camPos.set(car.x - Math.sin(car.h) * 9, 4, car.z - Math.cos(car.h) * 9);
camLook.set(car.x, 1, car.z);
if (JOLT) {
  joltReady = initJolt(terrain).then(() => {
    car = makeCar(CARS[carIndex]); resetCar(0);
    sceneryReady.then(() => addColliders(scenery.colliders, (x, z) => terrain.heightAt(x, z))).catch(() => null);
  }).catch((e) => {
    console.error('Jolt failed to load, using classic physics', e);
    JOLT = false; document.body.classList.remove('jolt');
  });
}
Promise.all([setCar(carIndex), sceryOrNull(), joltReady]).finally(() => {
  startReady = true;
  $('#play').disabled = false; $('#play').textContent = 'Drive';
  $('#loading').classList.add('hidden');
});
function sceryOrNull() { return sceneryReady.catch(() => null); }
requestAnimationFrame(frame);
if (params.has('debug')) $('#debug').classList.remove('hidden');
window.__game = { camera, state, scene, car: () => car, scenery, track, terrain };
