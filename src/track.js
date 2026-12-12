import * as THREE from 'three';
import { TRACK_POINTS, ROAD_HALF_WIDTH as HW } from './trackdata.js';
import { fbm, smoothstep, clamp, mulberry32 } from './noise.js';

export const HALF_WIDTH = HW;
const CELL = 12;

export class Track {
  constructor() {
    this.curve = new THREE.CatmullRomCurve3(
      TRACK_POINTS.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
    this.length = this.curve.getLength();
    const pts = this.curve.getSpacedPoints(Math.round(this.length));
    pts.pop();
    const n = (this.n = pts.length);
    this.step = this.length / n;
    this.px = new Float32Array(n); this.pz = new Float32Array(n);
    this.nx = new Float32Array(n); this.nz = new Float32Array(n); // left normal
    for (let i = 0; i < n; i++) { this.px[i] = pts[i].x; this.pz[i] = pts[i].z; }
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, b = (i + 1) % n;
      let tx = this.px[b] - this.px[a], tz = this.pz[b] - this.pz[a];
      const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      // forward (tx,tz) -> left normal: heading convention forward=(sin,cos), left=(cos,-sin)
      this.nx[i] = tz; this.nz[i] = -tx;
    }
    // curvature (signed, + = turning left)
    this.curv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - 4 + n) % n, b = (i + 4) % n;
      const ha = Math.atan2(-this.nz[a], this.nx[a]), hb = Math.atan2(-this.nz[b], this.nx[b]);
      let dh = hb - ha; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      this.curv[i] = dh / (8 * this.step);
    }
    this.hash = new Map();
    for (let i = 0; i < n; i++) {
      const k = this._key(Math.floor(this.px[i] / CELL), Math.floor(this.pz[i] / CELL));
      let arr = this.hash.get(k); if (!arr) this.hash.set(k, (arr = [])); arr.push(i);
    }
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, this.px[i]); maxX = Math.max(maxX, this.px[i]);
      minZ = Math.min(minZ, this.pz[i]); maxZ = Math.max(maxZ, this.pz[i]);
    }
    this.center = new THREE.Vector2((minX + maxX) / 2, (minZ + maxZ) / 2);
  }

  _key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }

  /** Nearest centreline sample. Returns {i, side (signed lateral, + = left), d (abs)} */
  nearest(x, z, out = {}) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const arr = this.hash.get(this._key(cx + dx, cz + dz));
      if (!arr) continue;
      for (const i of arr) {
        const ex = this.px[i] - x, ez = this.pz[i] - z, dd = ex * ex + ez * ez;
        if (dd < bd) { bd = dd; best = i; }
      }
    }
    if (best < 0) {
      for (let i = 0; i < this.n; i += 4) {
        const ex = this.px[i] - x, ez = this.pz[i] - z, dd = ex * ex + ez * ez;
        if (dd < bd) { bd = dd; best = i; }
      }
      const c = best;
      for (let j = -4; j <= 4; j++) {
        const i = (c + j + this.n) % this.n;
        const ex = this.px[i] - x, ez = this.pz[i] - z, dd = ex * ex + ez * ez;
        if (dd < bd) { bd = dd; best = i; }
      }
    }
    const side = (x - this.px[best]) * this.nx[best] + (z - this.pz[best]) * this.nz[best];
    // along-track distance from sample, used to refine d at large offsets
    const along = (x - this.px[best]) * -this.nz[best] + (z - this.pz[best]) * this.nx[best];
    out.i = best; out.side = side; out.d = Math.abs(side) < 30 ? Math.abs(side) : Math.hypot(side, along);
    return out;
  }

  heading(i) { return Math.atan2(-this.nz[i], this.nx[i]); }
}

// ---------- Terrain ----------
export class Terrain {
  constructor(track, size = 760, seg = 190) {
    this.track = track; this.size = size; this.seg = seg;
    this.ox = track.center.x - size / 2; this.oz = track.center.y - size / 2;
    this.cell = size / seg;
    const N = seg + 1;
    this.h = new Float32Array(N * N);
    this.dist = new Float32Array(N * N);
    const q = {};
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = this.ox + i * this.cell, z = this.oz + j * this.cell;
      track.nearest(x, z, q);
      this.dist[j * N + i] = q.d;
      this.h[j * N + i] = Terrain.heightFn(x, z, q.d);
    }
  }

  static heightFn(x, z, d) {
    const flat = HW + 6;
    const t = smoothstep(flat, flat + 38, d);
    let h = t * (fbm(x * 0.010 + 3.1, z * 0.010 - 1.7, 4) * 22 - 3);
    h += (fbm(x * 0.07, z * 0.07, 2) - 0.5) * 0.9 * smoothstep(flat, flat + 10, d);
    const sea = smoothstep(75, 150, d);
    h = h * (1 - sea) - 7 * sea;
    return h - 0.03;
  }

  heightAt(x, z) {
    const N = this.seg + 1;
    const gx = clamp((x - this.ox) / this.cell, 0, this.seg - 0.001);
    const gz = clamp((z - this.oz) / this.cell, 0, this.seg - 0.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    const a = this.h[j * N + i], b = this.h[j * N + i + 1], c = this.h[(j + 1) * N + i], d = this.h[(j + 1) * N + i + 1];
    // match the triangle split used by PlaneGeometry-style indexing (a,c,b / c,d,b)
    if (fx + fz < 1) return a + (b - a) * fx + (c - a) * fz;
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  }

  slopeAt(x, z) {
    const e = 1.5;
    return Math.hypot(this.heightAt(x + e, z) - this.heightAt(x - e, z), this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
  }

  buildMesh() {
    const N = this.seg + 1;
    const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
    const dirt = new THREE.Color('#a8825a'), dirtEdge = new THREE.Color('#8f7a4a');
    const grassA = new THREE.Color('#5f9a36'), grassB = new THREE.Color('#86ab3f');
    const sand = new THREE.Color('#e3cf98'), rock = new THREE.Color('#8b7d6b'), wet = new THREE.Color('#b59d6a');
    const c = new THREE.Color(), g = new THREE.Color();
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i, x = this.ox + i * this.cell, z = this.oz + j * this.cell, h = this.h[k], d = this.dist[k];
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      uv[k * 2] = x / 6; uv[k * 2 + 1] = z / 6;
      g.copy(grassA).lerp(grassB, fbm(x * 0.03, z * 0.03, 3));
      c.copy(dirtEdge).lerp(g, smoothstep(HW + 1, HW + 6 + fbm(x * 0.2, z * 0.2, 2) * 3, d));
      if (d < HW + 1) c.copy(dirt);
      const slope = this.slopeAt(x, z);
      c.lerp(rock, smoothstep(0.55, 0.95, slope));
      c.lerp(sand, smoothstep(1.4, 0.2, h) * smoothstep(60, 85, d));
      if (h < -0.6) c.copy(wet).lerp(new THREE.Color('#6f8f88'), smoothstep(-0.6, -4, h));
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
    const idx = new Uint32Array(this.seg * this.seg * 6);
    let p = 0;
    for (let j = 0; j < this.seg; j++) for (let i = 0; i < this.seg; i++) {
      const a = j * N + i, b = a + 1, cc = a + N, d = cc + 1;
      idx[p++] = a; idx[p++] = cc; idx[p++] = b;
      idx[p++] = cc; idx[p++] = d; idx[p++] = b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: grainTexture() });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }
}

function grainTexture() {
  const s = 128, cv = document.createElement('canvas'); cv.width = cv.height = s;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(s, s), r = mulberry32(7);
  for (let i = 0; i < s * s; i++) {
    const v = 215 + r() * 40;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// ---------- Road ----------
function roadTexture() {
  const w = 256, h = 512, cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'), r = mulberry32(42);
  ctx.fillStyle = '#a8825a'; ctx.fillRect(0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4, u = x / w;
    const n = fbm(x * 0.05, y * 0.05, 3) * 0.5 + fbm(x * 0.4, y * 0.4, 2) * 0.5;
    let v = 0.82 + n * 0.32 + (r() - 0.5) * 0.12;
    // two compacted wheel ruts
    const rut = Math.exp(-Math.pow((u - 0.3) / 0.06, 2)) + Math.exp(-Math.pow((u - 0.7) / 0.06, 2));
    v -= rut * 0.13;
    // crown of loose gravel in the middle, darker shoulders
    v += Math.exp(-Math.pow((u - 0.5) / 0.05, 2)) * 0.06;
    const edge = smoothstep(0.1, 0.0, u) + smoothstep(0.9, 1.0, u);
    img.data[k] = clamp(168 * v - edge * 25, 0, 255);
    img.data[k + 1] = clamp(130 * v - edge * 5, 0, 255);
    img.data[k + 2] = clamp(90 * v - edge * 15, 0, 255);
  }
  ctx.putImageData(img, 0, 0);
  for (let i = 0; i < 520; i++) { // pebbles
    const x = r() * w, y = r() * h, s = 0.6 + r() * 1.5, l = 38 + r() * 26;
    ctx.fillStyle = `hsl(${30 + r() * 15},${15 + r() * 20}%,${l}%)`;
    ctx.beginPath(); ctx.ellipse(x, y, s, s * (0.6 + r() * 0.4), r() * 3, 0, Math.PI * 2); ctx.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function buildRoad(track) {
  const n = track.n, W = HW + 1.2, Y = 0.03;
  const pos = new Float32Array(n * 2 * 3 + 6), uv = new Float32Array(n * 2 * 2 + 4);
  for (let i = 0; i <= n; i++) {
    const s = i % n;
    const k = i * 2;
    pos[k * 3] = track.px[s] + track.nx[s] * W; pos[k * 3 + 1] = Y; pos[k * 3 + 2] = track.pz[s] + track.nz[s] * W;
    pos[k * 3 + 3] = track.px[s] - track.nx[s] * W; pos[k * 3 + 4] = Y; pos[k * 3 + 5] = track.pz[s] - track.nz[s] * W;
    const v = (i * track.step) / 9;
    uv[k * 2] = 0; uv[k * 2 + 1] = v; uv[k * 2 + 2] = 1; uv[k * 2 + 3] = v;
  }
  const idx = [];
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: roadTexture() }));
  mesh.receiveShadow = true;

  // start / finish checker strip
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 16;
  const ctx = cv.getContext('2d');
  for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) {
    ctx.fillStyle = (x + y) % 2 ? '#222' : '#eee'; ctx.fillRect(x * 8, y * 8, 8, 8);
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const line = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 1.6),
    new THREE.MeshLambertMaterial({ map: tex, transparent: true, opacity: 0.85, depthWrite: false }));
  line.rotation.x = -Math.PI / 2;
  line.rotation.z = track.heading(0) + Math.PI / 2;
  line.rotation.order = 'YXZ';
  line.rotation.set(-Math.PI / 2, 0, 0);
  const g = new THREE.Group(); g.add(line);
  g.position.set(track.px[0], Y + 0.01, track.pz[0]);
  g.rotation.y = track.heading(0);
  line.rotation.z = 0;
  return { road: mesh, startLine: g };
}
