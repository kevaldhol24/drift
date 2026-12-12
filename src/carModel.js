import * as THREE from 'three';
import { GLTFLoader } from '../lib/addons.min.js';

// Polyfork free models (CC BY 4.0 mesh files) loaded from the Polyfork CDN.
export const CARS = [
  { id: 'wedge-coupe-80s-9f8b5e', name: "Wedge Coupe '80s", length: 4.4, color: '#e0482f', tune: { stats: { power: 5, grip: 5, drift: 6, handling: 5 } } },
  { id: 'hatchback-80s-e95554', name: "Hatchback '80s", length: 3.9, color: '#f2c230', tune: { enginePower: 88000, inertia: 1550, a: 1.15, b: 1.2, stats: { power: 4, grip: 6, drift: 4, handling: 7 } } },
  { id: 'muscle-car-60s-524d46', name: "Muscle Car '60s", length: 4.8, color: '#2f6fe0', tune: { enginePower: 118000, maxDrive: 7800, inertia: 1950, powerOversteer: 0.72, stats: { power: 7, grip: 4, drift: 7, handling: 4 } } },
  { id: 'scout-jeep-c02efe', name: 'Scout Jeep', length: 4.0, color: '#5c8a3a', tune: { muFront: 1.04, muRear: 1.1, enginePower: 85000, cgHeight: 0.7, powerOversteer: 0.5, stats: { power: 4, grip: 7, drift: 3, handling: 5 } } },
];
const CDN = 'https://polyfork.dev/cdn/';

const loader = new GLTFLoader();

/** Returns a THREE.Group (forward = +Z, ground at y=0) with userData.wheels [{pivot, spin, front, radius}] */
export async function loadCar(def, { timeout = 9000 } = {}) {
  try {
    const gltf = await Promise.race([
      loader.loadAsync(CDN + def.id + '.glb'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeout)),
    ]);
    return normalize(gltf.scene, def);
  } catch (e) {
    console.warn('Car model failed to load, using fallback', e);
    return fallbackCar(def);
  }
}

function normalize(src, def) {
  const root = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(src);
  root.add(inner);
  src.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(src);
  const size = box.getSize(new THREE.Vector3());
  if (size.x > size.z) inner.rotation.y = Math.PI / 2;
  if (def.flip) inner.rotation.y += Math.PI;
  inner.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(inner);
  box.getSize(size);
  const s = def.length / size.z;
  inner.scale.setScalar(s);
  inner.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(inner);
  const c = box.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y, -c.z);
  root.updateMatrixWorld(true);

  src.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true; o.receiveShadow = false;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { if (m.metalness !== undefined) m.metalness = Math.min(m.metalness, 0.4); }
    }
  });

  // find wheel meshes by name, cluster them per corner, and give each a pivot so they can steer and spin
  const wheelMeshes = [];
  src.traverse((o) => { if (o.isMesh && /wheel|tire|tyre|rim|hub/i.test(o.name + ' ' + (o.parent?.name || ''))) wheelMeshes.push(o); });
  const clusters = [];
  for (const m of wheelMeshes) {
    const b = new THREE.Box3().setFromObject(m);
    const ctr = b.getCenter(new THREE.Vector3());
    root.worldToLocal(ctr);
    let cl = clusters.find((k) => k.center.distanceTo(ctr) < 0.6);
    if (!cl) clusters.push((cl = { center: ctr.clone(), meshes: [], box: new THREE.Box3() }));
    cl.meshes.push(m); cl.box.union(b);
  }
  const wheels = [];
  if (clusters.length >= 4 && clusters.length <= 6) {
    for (const cl of clusters) {
      const ctr = cl.box.getCenter(new THREE.Vector3()); root.worldToLocal(ctr);
      const steerPivot = new THREE.Group(); steerPivot.position.copy(ctr);
      const spin = new THREE.Group(); steerPivot.add(spin);
      root.add(steerPivot); root.updateMatrixWorld(true);
      for (const m of cl.meshes) spin.attach(m);
      const sz = cl.box.getSize(new THREE.Vector3());
      wheels.push({ pivot: steerPivot, spin, front: ctr.z > 0, radius: Math.max(0.2, sz.y / 2), x: ctr.x, z: ctr.z });
    }
  }
  root.userData.wheels = wheels;
  root.userData.source = 'polyfork';
  root.userData.wheelNames = wheelMeshes.map((m) => m.name);
  return root;
}

export function fallbackCar(def) {
  const root = new THREE.Group();
  const body = new THREE.MeshLambertMaterial({ color: def.color || '#e0482f' });
  const dark = new THREE.MeshLambertMaterial({ color: '#222' });
  const glass = new THREE.MeshLambertMaterial({ color: '#9cc6e0' });
  const L = def.length || 4.3;
  const lower = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, L), body); lower.position.y = 0.55;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.5, L * 0.48), glass); cabin.position.set(0, 1.07, -0.15);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, L * 0.42), body); roof.position.set(0, 1.35, -0.2);
  for (const m of [lower, cabin, roof]) { m.castShadow = true; root.add(m); }
  const wheels = [];
  const wg = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14); wg.rotateZ(Math.PI / 2);
  for (const [x, z] of [[0.82, L * 0.33], [-0.82, L * 0.33], [0.82, -L * 0.32], [-0.82, -L * 0.32]]) {
    const pivot = new THREE.Group(); pivot.position.set(x, 0.36, z);
    const spin = new THREE.Group(); pivot.add(spin);
    const w = new THREE.Mesh(wg, dark); w.castShadow = true; spin.add(w);
    const hub = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.12), new THREE.MeshLambertMaterial({ color: '#bbb' })); spin.add(hub);
    root.add(pivot);
    wheels.push({ pivot, spin, front: z > 0, radius: 0.36, x, z });
  }
  root.userData.wheels = wheels;
  root.userData.source = 'fallback';
  return root;
}
