// Flat test ground (?world=plain): a big open plane with a grid and cone markers for practising drifts.
// Same interface as Terrain where the game needs it (heightAt, slopeAt, buildMesh, and the grid fields Jolt uses).
import * as THREE from 'three';

export class FlatGround {
  constructor(size = 2000, seg = 40) {
    this.size = size; this.seg = seg; this.cell = size / seg;
    this.ox = -size / 2; this.oz = -size / 2;
    this.h = new Float32Array((seg + 1) * (seg + 1));
  }
  heightAt() { return 0; }
  slopeAt() { return 0; }
  buildMesh() {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#b89b6e'; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = 'rgba(70,50,30,.18)'; g.lineWidth = 2;
    for (let i = 0; i <= 256; i += 32) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke(); }
    g.strokeStyle = 'rgba(70,50,30,.3)'; g.lineWidth = 3; g.strokeRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(this.size / 40, this.size / 40);
    tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(this.size, this.size), new THREE.MeshLambertMaterial({ map: tex }));
    m.rotation.x = -Math.PI / 2; m.receiveShadow = true;
    return m;
  }
}

/** Cone markers: a ring to drift around, a hairpin and a slalom. Visual only. */
export function buildMarkers() {
  const group = new THREE.Group();
  const geo = new THREE.ConeGeometry(0.28, 0.75, 10); geo.translate(0, 0.375, 0);
  const mat = new THREE.MeshLambertMaterial({ color: '#ff7a1a' });
  const pts = [];
  // start box and a ring (radius 22) ahead-left of the spawn
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; pts.push([-35 + Math.cos(a) * 22, 90 + Math.sin(a) * 22]); }
  // 90° corner: a road 14 m wide going +Z then turning to +X
  for (let z = 120; z <= 220; z += 10) pts.push([40 - 7, z], [40 + 7, z]);
  for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI / 2; pts.push([40 + 30 - Math.cos(a) * 37, 220 + Math.sin(a) * 37], [40 + 30 - Math.cos(a) * 23, 220 + Math.sin(a) * 23]); }
  for (let x = 80; x <= 180; x += 10) pts.push([x, 220 + 37], [x, 220 + 23]);
  // slalom
  for (let i = 0; i < 8; i++) pts.push([-120 + (i % 2) * 6, 60 + i * 18]);
  const im = new THREE.InstancedMesh(geo, mat, pts.length);
  const m4 = new THREE.Matrix4();
  pts.forEach(([x, z], i) => im.setMatrixAt(i, m4.makeTranslation(x, 0, z)));
  im.castShadow = true;
  group.add(im);
  return group;
}
