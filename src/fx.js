import * as THREE from 'three';

function softSprite() {
  const s = 64, cv = document.createElement('canvas'); cv.width = cv.height = s;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(cv); return t;
}

export class Dust {
  constructor(scene, max = 420) {
    this.max = max; this.i = 0;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max); this.age = new Float32Array(max); this.size0 = new Float32Array(max);
    this.alpha = new Float32Array(max); this.size = new Float32Array(max); this.tint = new Float32Array(max * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('tint', new THREE.BufferAttribute(this.tint, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: softSprite() }, scale: { value: 400 }, fogColor: { value: new THREE.Color() }, fogNear: { value: 1 }, fogFar: { value: 1000 } },
      vertexShader: `attribute float alpha; attribute float size; attribute vec3 tint; varying float vA; varying vec3 vT; varying float vDepth; uniform float scale;
        void main(){ vA=alpha; vT=tint; vec4 mv=modelViewMatrix*vec4(position,1.0); vDepth=-mv.z; gl_PointSize=size*scale/max(1.0,-mv.z); gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 fogColor; uniform float fogNear; uniform float fogFar; varying float vA; varying vec3 vT; varying float vDepth;
        void main(){ vec4 c=texture2D(map,gl_PointCoord); float f=smoothstep(fogNear,fogFar,vDepth); gl_FragColor=vec4(mix(vT,fogColor,f), c.a*vA); }`,
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
    for (let i = 0; i < max; i++) this.life[i] = 0;
  }

  emit(x, y, z, vx, vy, vz, size, life, r, g, b) {
    const i = this.i; this.i = (this.i + 1) % this.max;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.age[i] = 0; this.size0[i] = size;
    this.tint[i * 3] = r; this.tint[i * 3 + 1] = g; this.tint[i * 3 + 2] = b;
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.age[i] += dt;
      const k = this.age[i] / this.life[i];
      if (k >= 1) { this.life[i] = 0; this.alpha[i] = 0; continue; }
      const drag = Math.exp(-dt * 2.2);
      this.vel[i * 3] *= drag; this.vel[i * 3 + 2] *= drag; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * drag + 0.25 * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.size[i] = this.size0[i] * (0.6 + k * 2.4);
      this.alpha[i] = Math.min(1, k * 8) * (1 - k) * 0.55;
    }
    const a = this.points.geometry.attributes;
    a.position.needsUpdate = a.alpha.needsUpdate = a.size.needsUpdate = a.tint.needsUpdate = true;
  }
}

export class SkidMarks {
  constructor(scene, maxSeg = 900) {
    this.max = maxSeg; this.seg = 0;
    this.pos = new Float32Array(maxSeg * 4 * 3);
    this.col = new Float32Array(maxSeg * 4 * 4);
    const idx = new Uint32Array(maxSeg * 6);
    for (let s = 0; s < maxSeg; s++) {
      const v = s * 4; idx.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], s * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    mat.color.set('#4a3520');
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.last = [null, null];
    this.dirty = false;
  }

  /** wheel: 0|1; p: {x,y,z}; side vector (sx,sz) unit across the tyre; intensity 0..1 */
  add(wheel, x, y, z, sx, sz, intensity) {
    const last = this.last[wheel];
    if (intensity <= 0.05) { this.last[wheel] = null; return; }
    const w = 0.13;
    const cur = { lx: x + sx * w, lz: z + sz * w, rx: x - sx * w, rz: z - sz * w, y, a: intensity };
    if (!last) { this.last[wheel] = cur; return; }
    const dx = x - (last.lx + last.rx) / 2, dz = z - (last.lz + last.rz) / 2;
    if (dx * dx + dz * dz < 0.36) return;
    const s = this.seg; this.seg = (this.seg + 1) % this.max;
    const P = this.pos, C = this.col, o = s * 12, c = s * 16;
    P.set([last.lx, last.y, last.lz, last.rx, last.y, last.rz, cur.lx, cur.y, cur.lz, cur.rx, cur.y, cur.rz], o);
    const a0 = last.a * 0.7, a1 = cur.a * 0.7;
    C.set([1, 1, 1, a0, 1, 1, 1, a0, 1, 1, 1, a1, 1, 1, 1, a1], c);
    this.last[wheel] = cur;
    this.dirty = true;
  }

  break() { this.last = [null, null]; }

  update() {
    if (!this.dirty) return;
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.color.needsUpdate = true;
    this.dirty = false;
  }
}
