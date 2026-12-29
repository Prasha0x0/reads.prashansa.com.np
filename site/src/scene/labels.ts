import * as T from 'three';

export function italicLabel(text: string) {
  const c = document.createElement('canvas'),
    ctx = c.getContext('2d')!;
  ctx.font = 'italic 500 62px Newsreader';
  c.width = Math.ceil(ctx.measureText(text).width) + 20;
  c.height = 90;
  ctx.font = 'italic 500 62px Newsreader';
  ctx.shadowColor = '#101619';
  ctx.shadowBlur = 4;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#12222b';
  ctx.strokeText(text, 10, 62);
  ctx.fillStyle = '#fff1ce';
  ctx.fillText(text, 10, 62);
  const map = new T.CanvasTexture(c);
  map.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(
    new T.SpriteMaterial({ map, fog: false, toneMapped: false, transparent: true, depthTest: false, depthWrite: false }),
  );
  sprite.renderOrder = 5;
  const g = new T.BufferGeometry().setAttribute(
    'position',
    new T.Float32BufferAttribute(new Float32Array(6), 3),
  );
  const line = new T.Line(
    g,
    new T.LineBasicMaterial({ color: '#e8c882', transparent: true, depthTest: false }),
  );
  line.frustumCulled = false;
  line.renderOrder = 4;
  return { sprite, line, aspect: c.width / c.height };
}
type Rect = { x: number; y: number; w: number; h: number };
export function placeLabel(
  label: ReturnType<typeof italicLabel>,
  anchor: T.Vector3,
  camera: T.PerspectiveCamera,
  width: number,
  height: number,
  opacity: number,
  occupied: Rect[],
) {
  const { sprite, line } = label;
  sprite.visible = line.visible = false;
  if (opacity < 0.08) return;
  const ndc = anchor.clone().project(camera);
  if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1 || ndc.z > 1) return;
  const x = ((1 + ndc.x) * width) / 2,
    y = ((1 - ndc.y) * height) / 2;
  const h = width < 650 ? 26 : 35,
    w = h * label.aspect;
  const unit =
    (2 *
      Math.tan((camera.fov * Math.PI) / 360) *
      -anchor.clone().applyMatrix4(camera.matrixWorldInverse).z) /
    height;
  const right = new T.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const up = new T.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  for (const [dx, dy] of [
    [12, -22],
    [12, 29],
    [-w - 12, -22],
    [-w - 12, 29],
    [16, -61],
    [-w / 2, 28],
  ]) {
    const r = { x: x + dx, y: y + dy - h / 2, w, h };
    if (
      r.x < 20 ||
      r.y < 8 ||
      r.x + w > width - 20 ||
      r.y + h > height - 8 ||
      occupied.some(
        (a) => r.x < a.x + a.w + 8 && r.x + w + 8 > a.x && r.y < a.y + a.h + 5 && r.y + h + 5 > a.y,
      )
    )
      continue;
    occupied.push(r);
    sprite.position
      .copy(anchor)
      .addScaledVector(right, (dx + w / 2) * unit)
      .addScaledVector(up, -dy * unit);
    sprite.scale.set(w * unit, h * unit, 1);
    const tip = anchor
      .clone()
      .addScaledVector(right, (dx < 0 ? dx + w : dx) * unit)
      .addScaledVector(up, -dy * unit);
    const p = line.geometry.attributes.position;
    p.setXYZ(0, anchor.x, anchor.y, anchor.z);
    p.setXYZ(1, tip.x, tip.y, tip.z);
    p.needsUpdate = true;
    sprite.material.opacity = opacity;
    line.material.opacity = opacity * 0.65;
    sprite.visible = line.visible = true;
    break;
  }
}
