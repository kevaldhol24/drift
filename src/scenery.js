import * as THREE from 'three';
import { GLTFLoader, MeshoptDecoder } from '../lib/addons.min.js';
import { mulberry32, smoothstep } from './noise.js';
import { HALF_WIDTH as HW } from './track.js';

const BASE = './assets/synty/';

function tex(url) {
  const t = new THREE.TextureLoader().load(url);
  t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

// thin foliage cards get dark under plain lambert (normals point sideways), so add the texture as emissive too
function foliage(map, bright, glow) {
  const m = new THREE.MeshLambertMaterial({ map, alphaTest: 0.42, side: THREE.DoubleSide, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: glow });
  m.color.setScalar(bright);
  return m;
}

function swayMaterial(mat, uniforms, amount) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 ip = vec3(instanceMatrix[3][0], 0.0, instanceMatrix[3][2]);
      #else
        vec3 ip = vec3(0.0);
      #endif
      float sw = pow(max(position.y, 0.0), 1.5) * ${amount.toFixed(4)};
      transformed.x += sin(uTime * 1.3 + ip.x * 0.05 + ip.z * 0.03) * sw;
      transformed.z += cos(uTime * 1.1 + ip.z * 0.05) * sw * 0.6;`);
  };
  return mat;
}

export class Scenery {
  constructor(scene, track, terrain, { mobile = false, shadows = true } = {}) {
    this.scene = scene; this.track = track; this.terrain = terrain;
    this.mobile = mobile; this.shadows = shadows;
    this.uniforms = { uTime: { value: 0 } };
    this.colliders = [];
    this.colHash = new Map();
  }

  async build() {
    let models;
    try {
      const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.loadAsync(BASE + 'props.glb');
      models = this._fromGltf(gltf.scene);
    } catch (e) {
      console.warn('Synty props unavailable, using simple shapes', e);
      models = this._fallbackModels();
    }
    this._place(models);
  }

  _fromGltf(root) {
    const u = this.uniforms;
    const mats = {
      palm: swayMaterial(new THREE.MeshLambertMaterial({ map: tex(BASE + 'palm.png'), alphaTest: 0.45, side: THREE.DoubleSide }), u, 0.006),
      bush: swayMaterial(foliage(tex(BASE + 'bush.png'), 1.5, 0.55), u, 0.02),
      grass: swayMaterial(foliage(tex(BASE + 'grass.png'), 1.35, 0.5), u, 0.08),
      rock: new THREE.MeshLambertMaterial({ color: '#9a8c7a', flatShading: true }),
      atlas: new THREE.MeshLambertMaterial({ map: tex(BASE + 'atlas.png') }),
    };
    const models = {};
    root.updateMatrixWorld(true);
    for (const node of root.children) {
      const group = node.userData.group || 'rock';
      const parts = [];
      const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
      node.traverse((o) => {
        if (!o.isMesh) return;
        const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
        parts.push({ geometry: o.geometry, material: mats[group], matrix: m });
      });
      const box = new THREE.Box3();
      for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox.clone().applyMatrix4(p.matrix)); }
      models[node.name] = { parts, box, group };
    }
    return models;
  }

  _fallbackModels() {
    const trunk = new THREE.CylinderGeometry(0.18, 0.3, 7, 6); trunk.translate(0, 3.5, 0);
    const crown = new THREE.ConeGeometry(2.6, 1.6, 7); crown.translate(0, 7.3, 0);
    const bush = new THREE.IcosahedronGeometry(1.1, 0); bush.translate(0, 0.7, 0);
    const rock = new THREE.DodecahedronGeometry(1.2, 0); rock.scale(1, 0.7, 1); rock.translate(0, 0.4, 0);
    const brown = new THREE.MeshLambertMaterial({ color: '#7a5a3a', flatShading: true });
    const green = new THREE.MeshLambertMaterial({ color: '#3f8a35', flatShading: true });
    const grey = new THREE.MeshLambertMaterial({ color: '#9a8c7a', flatShading: true });
    const I = new THREE.Matrix4();
    const mk = (parts, group) => { const box = new THREE.Box3(); for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); } return { parts, box, group }; };
    return {
      Tree_Palm_01: mk([{ geometry: trunk, material: brown, matrix: I }, { geometry: crown, material: green, matrix: I }], 'palm'),
      Bush_Tropical_01: mk([{ geometry: bush, material: green, matrix: I }], 'bush'),
      Rock_01: mk([{ geometry: rock, material: grey, matrix: I }], 'rock'),
    };
  }

  _place(models) {
    const T = this.track, terr = this.terrain, rnd = mulberry32(1234);
    const q = {};
    const buckets = {}; // modelName -> [Matrix4]
    const add = (name, x, z, rotY, scale, collider) => {
      if (!models[name]) return false;
      const y = terr.heightAt(x, z);
      if (y < -0.25) return false;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y - 0.05, z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(scale, scale, scale));
      (buckets[name] ||= []).push(m);
      if (collider) this._addCollider(x, z, collider * scale);
      return true;
    };
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const alongRoad = (minD, maxD, bias = 1.5) => {
      const i = Math.floor(rnd() * T.n), side = rnd() < 0.5 ? -1 : 1;
      const d = minD + Math.pow(rnd(), bias) * (maxD - minD);
      return [T.px[i] + T.nx[i] * d * side, T.pz[i] + T.nz[i] * d * side, i, side];
    };
    const clearOfRoad = (x, z, min) => T.nearest(x, z, q).d > min;
    const has = (n) => !!models[n];
    const palms = ['Tree_Palm_01', 'Tree_Palm_02', 'Tree_Palm_03', 'Tree_Palm_04'].filter(has);
    const ferns = ['Fern_01', 'Fern_02', 'Fern_04', 'Bush_Palm_03'].filter(has);
    const bushes = ['Bush_Tropical_01', 'Bush_Tropical_03'].filter(has);
    const grass = ['Grass_Tall_Clump_02', 'Grass_Tall_Clump_03'].filter(has);
    const rocks = ['Rock_01', 'Rock_02', 'Rock_03', 'Rock_05'].filter(has);
    const cliffs = ['Rock_06', 'Rock_Cliff_01', 'Rock_Cliff_02'].filter(has);
    const k = this.mobile ? 0.6 : 1;

    // palms line the road, thicker on the outside of corners
    for (let n = 0; n < 260 * k; n++) {
      const [x, z] = alongRoad(HW + 5, HW + 38, 1.6);
      if (!clearOfRoad(x, z, HW + 4.5) || terr.slopeAt(x, z) > 0.6) continue;
      add(pick(palms), x, z, rnd() * 6.28, 0.8 + rnd() * 0.5, 0.45);
    }
    for (let n = 0; n < 160 * k; n++) { // palms on the hills
      const x = terr.ox + rnd() * terr.size, z = terr.oz + rnd() * terr.size;
      if (!clearOfRoad(x, z, HW + 12) || terr.slopeAt(x, z) > 0.5) continue;
      add(pick(palms), x, z, rnd() * 6.28, 0.9 + rnd() * 0.6, 0.45);
    }
    if (ferns.length) for (let n = 0; n < 200 * k; n++) {
      const [x, z] = alongRoad(HW + 3, HW + 25, 1.4);
      if (!clearOfRoad(x, z, HW + 2.5)) continue;
      add(pick(ferns), x, z, rnd() * 6.28, 0.8 + rnd() * 0.6, 0);
    }
    if (bushes.length) for (let n = 0; n < 170 * k; n++) {
      const [x, z] = alongRoad(HW + 3.5, HW + 30, 1.3);
      if (!clearOfRoad(x, z, HW + 3)) continue;
      add(pick(bushes), x, z, rnd() * 6.28, 0.9 + rnd() * 0.7, 0);
    }
    if (grass.length) for (let n = 0; n < 900 * k; n++) {
      const [x, z] = alongRoad(HW + 1.2, HW + 16, 2.2);
      if (!clearOfRoad(x, z, HW + 1)) continue;
      add(pick(grass), x, z, rnd() * 6.28, 0.8 + rnd() * 0.8, 0);
    }
    if (rocks.length) for (let n = 0; n < 110 * k; n++) {
      const [x, z] = alongRoad(HW + 4, HW + 45, 1.2);
      if (!clearOfRoad(x, z, HW + 3.5)) continue;
      const s = 0.7 + rnd() * 1.1;
      const name = pick(rocks), b = models[name].box;
      add(name, x, z, rnd() * 6.28, s, Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * 0.38);
    }
    if (cliffs.length) for (let n = 0; n < 50; n++) {
      const x = terr.ox + rnd() * terr.size, z = terr.oz + rnd() * terr.size;
      if (!clearOfRoad(x, z, HW + 25) || terr.heightAt(x, z) < 2) continue;
      add(pick(cliffs), x, z, rnd() * 6.28, 1 + rnd() * 1.5, 0);
    }
    // tiki torches + barrels on the outside of the tight corners
    let lastMark = -999;
    for (let i = 0; i < T.n; i += 3) {
      const c = T.curv[i];
      if (Math.abs(c) < 1 / 30 || i - lastMark < 25) continue;
      lastMark = i;
      const side = c > 0 ? -1 : 1; // outside of the turn
      for (const off of [-8, 0, 8]) {
        const j = (i + off + T.n) % T.n;
        const x = T.px[j] + T.nx[j] * (HW + 2.6) * side, z = T.pz[j] + T.nz[j] * (HW + 2.6) * side;
        add(off === 0 && models['Prop_Barrel_01'] ? 'Prop_Barrel_01' : 'Prop_Tiki_Torch_01', x, z, rnd() * 6.28, 1, off === 0 ? 0.5 : 0.25);
      }
    }
    // torches flanking the start line
    for (const s of [-1, 1]) add('Prop_Tiki_Torch_01', T.px[0] + T.nx[0] * (HW + 1.6) * s, T.pz[0] + T.nz[0] * (HW + 1.6) * s, 0, 1.2, 0.25);

    for (const [name, mats] of Object.entries(buckets)) {
      const model = models[name];
      for (const part of model.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, mats.length);
        const tmp = new THREE.Matrix4();
        mats.forEach((m, i) => im.setMatrixAt(i, tmp.multiplyMatrices(m, part.matrix)));
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
        const big = model.group === 'palm' && !name.startsWith('Fern') && !name.startsWith('Bush');
        im.castShadow = this.shadows && (big || model.group === 'rock' || model.group === 'atlas');
        im.receiveShadow = model.group !== 'grass';
        this.scene.add(im);
      }
    }
  }

  _addCollider(x, z, r) {
    const c = { x, z, r }; this.colliders.push(c);
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    const key = cx * 92837111 ^ cz * 689287499;
    let a = this.colHash.get(key); if (!a) this.colHash.set(key, (a = [])); a.push(c);
  }

  query(x, z, out = []) {
    out.length = 0;
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const a = this.colHash.get((cx + dx) * 92837111 ^ (cz + dz) * 689287499);
      if (a) for (const c of a) out.push(c);
    }
    return out;
  }

  update(t) { this.uniforms.uTime.value = t; }
}
