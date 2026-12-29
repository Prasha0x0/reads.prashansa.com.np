import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

function surface(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d')!;
}
function texture(ctx: CanvasRenderingContext2D) {
  const t = new T.CanvasTexture(ctx.canvas);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const cloth = [
  '#954945',
  '#245b63',
  '#465b44',
  '#664c66',
  '#925d39',
  '#354b70',
  '#74424c',
  '#48615c',
  '#756040',
];
function clothFace(w: number, h: number, index: number) {
  const c = surface(w, h);
  // Weave repeats across the binding. Stamp one dyed swatch beneath the full-resolution foil.
  const size = 60;
  const swatch = surface(size, size);
  swatch.fillStyle = cloth[index % cloth.length];
  swatch.fillRect(0, 0, size, size);
  const pixels = swatch.getImageData(0, 0, size, size);
  let seed = index + 71;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed / 4294967296 - 0.5) * 8 + (x % 3 ? -1 : 4) + (y % 3 ? -1 : 3);
      for (let ch = 0; ch < 3; ch++) pixels.data[(y * size + x) * 4 + ch] += grain;
    }
  }
  swatch.putImageData(pixels, 0, 0);
  c.fillStyle = c.createPattern(swatch.canvas, 'repeat')!;
  c.fillRect(0, 0, w, h);
  c.strokeStyle = 'rgba(225,199,160,.22)';
  c.lineWidth = 3;
  c.strokeRect(1, 1, w - 2, h - 2);
  return c;
}
function foilMaterial(ctx: CanvasRenderingContext2D, foil: CanvasRenderingContext2D) {
  ctx.drawImage(foil.canvas, 0, 0);
  const mask = texture(foil);
  mask.colorSpace = T.NoColorSpace;
  return new T.MeshStandardMaterial({
    map: texture(ctx),
    metalness: 0.55,
    metalnessMap: mask,
    roughness: 0.54,
    bumpMap: mask,
    bumpScale: 0.012,
  });
}
function gilt(ctx: CanvasRenderingContext2D) {
  const g = ctx.createLinearGradient(0, 0, ctx.canvas.width, ctx.canvas.height);
  g.addColorStop(0, '#e1b16e');
  g.addColorStop(0.4, '#fff0c2');
  g.addColorStop(0.65, '#d7ae71');
  g.addColorStop(1, '#ffdf96');
  ctx.fillStyle = ctx.strokeStyle = g;
}
function titleLines(title: string) {
  const words = title.split(' '),
    lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && (line + ' ' + word).length > 13) {
      lines.push(line);
      line = '';
    }
    line += (line ? ' ' : '') + word;
  }
  return [...lines, line];
}
function faces(title: string, index: number) {
  const cover = clothFace(512, 768, index),
    mark = surface(512, 768);
  gilt(mark);
  mark.lineWidth = 3;
  mark.strokeRect(28, 26, 456, 716);
  mark.lineWidth = 1;
  mark.strokeRect(35, 34, 442, 700);
  mark.textAlign = 'center';
  mark.font = 'italic 500 56px Newsreader';
  const lines = titleLines(title);
  lines.forEach((line, i) => mark.fillText(line, 256, 170 + i * 62, 410));
  // Each binding has a different foil fan, stamped with fine lines above the tail.
  mark.save();
  mark.translate(256, 555);
  mark.lineWidth = 1.7;
  const lobes = 3 + (index % 7);
  for (let j = 0; j < 14; j++) {
    mark.beginPath();
    for (let i = 0; i <= 240; i++) {
      const a = (i * Math.PI) / 120,
        r = 64 + j * 2.6 + 18 * Math.cos(a * lobes + j * 0.09);
      const x = Math.cos(a) * r,
        y = Math.sin(a) * r;
      if (i) mark.lineTo(x, y);
      else mark.moveTo(x, y);
    }
    mark.stroke();
  }
  mark.restore();
  const spine = clothFace(192, 896, index),
    spineMark = surface(192, 896);
  gilt(spineMark);
  for (const y of [42, 48, 133, 141, 753, 761, 843, 850]) spineMark.fillRect(5, y, 182, 2);
  spineMark.save();
  spineMark.translate(95, 447);
  spineMark.rotate(-Math.PI / 2);
  spineMark.textAlign = 'center';
  spineMark.font = '500 57px Newsreader';
  spineMark.fillText(title, 0, 17, 569);
  spineMark.restore();
  return { cover: foilMaterial(cover, mark), spine: foilMaterial(spine, spineMark) };
}
function box(w: number, h: number, d: number, material: T.Material | T.Material[], radius = 0.025) {
  return new T.Mesh(new RoundedBoxGeometry(w, h, d, 2, radius), material);
}
function pageEdges() {
  const c = surface(256, 256);
  c.fillStyle = '#e8d9ae';
  c.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 2) {
    c.fillStyle = x % 10 ? 'rgba(111,79,42,.19)' : 'rgba(73,56,40,.37)';
    c.fillRect(x, 0, 1, 256);
  }
  return new T.MeshStandardMaterial({ map: texture(c), roughness: 0.96 });
}
export function boundBook(title: string, index: number) {
  const w = 0.46 + ((index * 7) % 9) * 0.036,
    h = 2.45 + ((index * 5) % 7) * 0.115,
    d = 1.54 + ((index * 3) % 5) * 0.09;
  const group = new T.Group(),
    printed = faces(title, index);
  const solid = new T.MeshStandardMaterial({ color: cloth[index % cloth.length], roughness: 0.92 });
  const paper = pageEdges();
  group.add(box(w - 0.07, h - 0.12, d - 0.09, paper, 0.03));
  // Hinge the front board at the spine, leaving the fore-edge free to open.
  const hinge = new T.Group();
  hinge.position.set(w / 2, 0, d / 2 - 0.035);
  const front = box(0.064, h, d, [printed.cover, solid, solid, solid, solid, solid], 0.02);
  front.position.z = -d / 2 + 0.035;
  hinge.add(front);
  group.add(hinge);
  const back = box(0.064, h, d, solid, 0.02);
  back.position.x = -w / 2;
  group.add(back);
  const curve = new T.PlaneGeometry(w + 0.075, h, 18, 1);
  const vertices = curve.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    const u = curve.attributes.uv.getX(i);
    vertices.setZ(i, d / 2 + 0.115 * Math.sin(Math.PI * u));
  }
  curve.computeVertexNormals();
  group.add(new T.Mesh(curve, printed.spine));
  return { group, hinge, width: w, height: h, depth: d };
}
export function plank(width: number, dark = false) {
  const c = surface(1024, 128);
  c.fillStyle = '#785337';
  c.fillRect(0, 0, 1024, 128);
  for (let i = 0; i < 160; i++) {
    c.strokeStyle = i % 5 ? 'rgba(44,23,14,.26)' : 'rgba(230,167,100,.39)';
    c.beginPath();
    for (let x = 0; x <= 1024; x += 8) {
      const y = i * 0.81 + Math.sin(x * 0.009 + i * 0.059) * 2.1 + Math.sin(x * 0.029 + i * 0.12);
      if (x) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.stroke();
  }
  return box(
    width,
    0.22,
    2.22,
    new T.MeshStandardMaterial({
      map: texture(c),
      color: dark ? '#302b30' : '#ffffff',
      roughness: dark ? 0.93 : 0.68,
    }),
    0.065,
  );
}
export function contactShadow() {
  const c = surface(96, 96),
    g = c.createRadialGradient(48, 48, 1, 48, 48, 47);
  g.addColorStop(0, 'rgba(22,13,9,.85)');
  g.addColorStop(1, 'rgba(22,13,9,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 96, 96);
  const shadow = new T.Mesh(
    new T.PlaneGeometry(1, 1),
    new T.MeshBasicMaterial({ map: texture(c), transparent: true, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  return shadow;
}
