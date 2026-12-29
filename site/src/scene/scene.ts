import * as T from 'three';
import { readMap, readPop } from '../lib/artifacts.ts';
import shelf from '../data/film-shelf.json';
import { timeline, ease, flight, signal } from './timeline.ts';
import { lightFan } from './signals.ts';
import { bindAtlas, leafHeight, onLeaf, starInk } from './atlas.ts';
import { mapRelief } from './relief.ts';
import { boundBook, contactShadow, plank } from './bindings.ts';
import { italicLabel, placeLabel } from './labels.ts';

async function asset(path: string) {
  const response = await fetch('/models/' + path);
  if (!response.ok) throw Error('Cannot read film data');
  return response.arrayBuffer();
}
export async function loadData() {
  const [map, pop, roman, italic] = await Promise.all([
    asset(shelf.map),
    asset(shelf.popularity),
    document.fonts.load('500 48px Newsreader'),
    document.fonts.load('italic 500 48px Newsreader'),
  ]);
  if (!roman.length || !italic.length) throw Error('Newsreader unavailable');
  const points = readMap(map),
    popularity = readPop(pop);
  if (points.length !== 3 * popularity.length) throw Error('Map and popularity row counts differ');
  return { points, popularity };
}

const titles: Record<string, string> = shelf.titles;
const palette = [
  '#ef964b',
  '#4cc2bf',
  '#df745f',
  '#80a5f0',
  '#c3ab63',
  '#79c59b',
  '#b59de9',
  '#edba6a',
];
const nextFrame = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export async function createScene(canvas: HTMLCanvasElement, data: Awaited<ReturnType<typeof loadData>>) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor('#101c26');
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(36, 1, 0.1, 120);
  scene.fog = new T.FogExp2('#101c26', 0.021);
  scene.add(new T.HemisphereLight(0xd0dfea, 0x323d47, 1.25));
  const key = new T.DirectionalLight(0xffdeaf, 2.85);
  key.position.set(-4, 7, 8);
  scene.add(key);
  const rim = new T.DirectionalLight(0x85d6ff, 2.35);
  rim.position.set(4, 4, -4);
  scene.add(rim);
  await nextFrame();
  const table = plank(40, true);
  table.scale.z = 15;
  table.position.set(0, -4.1, -3);
  scene.add(table);
  const cloud = new T.Group();
  scene.add(cloud);
  const relief = mapRelief(data.points),
    paint = bindAtlas(cloud, relief, data.points, palette),
    count = data.popularity.length;
  const positions = new Float32Array(count * 3),
    colors = new Float32Array(count * 3),
    importance = new Float32Array(count),
    ridges = new Float32Array(count);
  const mapRow = (id: number) => {
    const x = (data.points[id * 3] / 65535 - 0.5) * 15,
      y = (data.points[id * 3 + 1] / 65535 - 0.5) * 10,
      p = data.popularity[id] / 65535;
    return { x, y, p, r: relief(x, y) + 0.045 + 0.18 * p };
  };
  const tones = palette.map((c) => new T.Color(c));
  for (let i = 0; i < count; i++) {
    if (i % 12000 === 0) await nextFrame();
    const id = (i * 7919 + 149) % count,
      { x, y, p, r } = mapRow(id);
    positions.set([x, y, leafHeight(x) + 0.018], 3 * i);
    tones[data.points[id * 3 + 2] % tones.length].toArray(colors, 3 * i);
    importance[i] = p;
    ridges[i] = r;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setAttribute('ink', new T.BufferAttribute(colors, 3));
  geo.setAttribute('popularity', new T.BufferAttribute(importance, 1));
  geo.setAttribute('ridge', new T.BufferAttribute(ridges, 1));
  const dust = starInk(),
    halo = starInk(true);
  cloud.add(new T.Points(geo, dust), new T.Points(geo, halo));
  const regions = shelf.labels.map((c) => {
    const x = (c.center[0] / 65535 - 0.5) * 15,
      y = (c.center[1] / 65535 - 0.5) * 10,
      name = italicLabel(c.label);
    scene.add(name.sprite, name.line);
    return { x, y, r: relief(x, y) + 0.17, name };
  });
  type FilmBook = ReturnType<typeof boundBook> & { id: number; shadow: ReturnType<typeof contactShadow>; origin: ReturnType<typeof mapRow> };
  const shelves: { board: ReturnType<typeof plank>; books: FilmBook[] }[] = [];
  for (const [bank, source] of [shelf.input, shelf.output].entries()) {
    const board = plank(bank ? 4.48 : 4.9);
    scene.add(board);
    const books = [];
    for (const [i, b] of source.entries()) {
      await nextFrame();
      const book = boundBook(titles[b.id], i + bank * 5),
        shadow = contactShadow();
      scene.add(book.group, shadow);
      books.push({ ...book, id: b.id, shadow, origin: mapRow(b.id) });
    }
    shelves.push({ board, books });
  }
  const strongest = Math.max(...shelf.output.map((p) => p.reasons[0].amount));
  const paths = shelf.output.map((p) => {
    const reason = p.reasons[0],
      source = shelves[0].books.find((b) => b.id === reason.book)!;
    const pair = lightFan(
      tones[data.points[p.id * 3 + 2] % tones.length],
      reason.amount / strongest,
    );
    scene.add(pair.fan, pair.ring);
    return { pair, source, target: mapRow(p.id) };
  });
  const first = shelf.output[0].reasons[0];
  const clue = italicLabel(
    (first.kind === 'cf' ? 'Often read with ' : 'Similar descriptions to ') + titles[first.book],
  );
  scene.add(clue.sprite, clue.line);
  let width = 1,
    height = 1,
    detail = 1;
  const focus = new T.Vector3();
  function seek(seconds: number, plate = false) {
    const s = timeline(seconds),
      portrait = width / height < 1.05,
      fold = 0.92 * (1 - s.light),
      rise = 0.08 + 0.92 * s.light;
    cloud.rotation.set(-1.03 + 0.57 * s.glide, -0.14 + 0.21 * s.glide, -0.12 + 0.1 * s.glide);
    // Draw the map in toward the upright shelves during the portrait reveal.
    // The light fans and books use this same transform for their map positions.
    cloud.scale.setScalar(portrait ? 1 - 0.25 * s.shelf : 1);
    cloud.position.set(0, -0.1 + 1.45 * s.shelf, -2.7);
    cloud.updateMatrixWorld();
    const enter = ease(0, 1.45, s.t) * (1 - ease(21, 24, s.t));
    const reveal = ease(1.25, 5.25, s.t) * (1 - ease(21, 24, s.t));
    camera.position.set(
      -2.3 + 1.25 * enter + 2 * reveal,
      1.08 + 0.32 * enter + 2.32 * reveal,
      (portrait ? 6.8 : 7.2) - 2.3 * enter + (portrait ? 19 : 10.7) * reveal,
    );
    focus.set(-1.1 + 1.05 * s.glide, 0.45 - (portrait ? 2.5 : 0.5) * s.glide, -1.3);
    // Pull back just for the portrait search so the four real endpoints fit.
    const tracing = ease(10, 11.8, s.t) * (1 - ease(16.8, 18.9, s.t));
    const panorama = Math.min(1, Math.max(0, (camera.aspect - 1.15) / 0.45));
    // Reserve the left column for the story and the top of the portrait for controls.
    // Distance varies with the canvas aspect so the outer cover boards stay in frame.
    // Fit both shelves inside the space between Skip and the two-line caption.
    const usableHeight = Math.max(height * 0.36, height - 228);
    const viewSlope = 2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    const portraitRest = Math.max(8.95 / camera.aspect, 2.3 + 7.4 * height / (usableHeight * viewSlope));
    const distance = portrait
      ? portraitRest + 0.65 * tracing
      : Math.max(12.4, 23.5 / camera.aspect + 3.6);
    camera.position.lerp(
      new T.Vector3(0.65 - 2 * panorama, 3.1, distance),
      s.shelf,
    );
    focus.lerp(new T.Vector3(portrait ? -0.12 * tracing : -2.85 * panorama, portrait ? 0.35 : -0.32, 0.55), s.shelf);
    if (plate) {
      // The poster has no headline column. Fit both landed shelves edge to edge.
      camera.position.set(0.45, 2.6, 1.8 + 11.35 / (0.65 * camera.aspect));
      focus.set(0, 0.65, 0.55);
    }
    key.intensity = 2.85 + (portrait ? 1.45 * s.shelf : 0);
    rim.intensity = 2.35 + (portrait ? 0.9 * s.shelf : 0);
    key.position.x = -4 + 2.5 * Math.sin(s.shelf * Math.PI * 0.8 + s.picks * 0.55);
    camera.lookAt(focus);
    camera.updateMatrixWorld();
    paint(1 - s.shelf, fold, rise);
    dust.uniforms.fold.value = fold;
    dust.uniforms.rise.value = rise;
    dust.uniforms.glide.value = s.light;
    dust.uniforms.strength.value = 1.9 - 0.15 * s.shelf;
    for (const k of Object.keys(dust.uniforms))
      if (k !== 'halo') halo.uniforms[k].value = dust.uniforms[k].value;
    const occupied: { x: number; y: number; w: number; h: number }[] = [];
    regions.forEach((r, i) =>
      placeLabel(
        r.name,
        cloud.localToWorld(onLeaf(r.x, r.y, r.r, fold, rise)),
        camera,
        width,
        height,
        i > 1 && (portrait || detail < 0.5) ? 0 : s.labels[i] * (1 - ease(4.5, 5.6, s.t)),
        occupied,
      ),
    );
    for (const [bank, row] of shelves.entries()) {
      const boardIn = bank ? s.picks : s.shelf;
      const x = portrait ? 0 : bank ? 2.52 : -2.58,
        y = portrait ? (bank ? -2.45 : 1.18) : -1.45;
      row.board.position.set(x, y, 0.48);
      row.board.scale.set(Math.max(0.001, boardIn), 1, Math.max(0.001, boardIn));
      row.board.visible = boardIn > 0.03;
      let cursor = x - row.books.reduce((v, b) => v + b.width + 0.11, 0) / 2 - 0.25;
      row.books.forEach((b, i) => {
        const { f, arc, rebound } = flight(s.t, bank, i);
        const hero = i === row.books.length - 1,
          landing = cursor + b.width / 2 + (hero ? 0.49 : 0);
        cursor += b.width + 0.11;
        const destination = new T.Vector3(
          landing,
          y + 0.11 + b.height / 2,
          0.53 + (hero ? 0.16 : 0),
        );
        const a = b.origin,
          start = cloud.localToWorld(onLeaf(a.x, a.y, a.r, fold, rise));
        b.group.position.copy(start).lerp(destination, f);
        b.group.position.y += arc * (hero ? 1.35 : 0.88) + 0.14 * rebound;
        b.group.position.z += arc * (hero ? 3.4 : 1.15);
        b.group.rotation.set(
          0.4 * arc,
          (hero ? -0.79 : -0.12 + 0.04 * (i % 3)) - 1.82 * arc,
          (hero ? -0.045 : 0.025 * ((i % 3) - 1)) + 0.23 * arc - 0.06 * rebound,
        );
        b.hinge.rotation.y = 0;
        b.group.scale.setScalar(0.006 + 0.994 * f);
        b.group.visible = f > 0.002;
        b.shadow.position.set(landing, y + 0.115, destination.z);
        b.shadow.scale.set(b.width * 2.4, b.depth * 1.16, 1);
        b.shadow.visible = f > 0.93;
      });
    }
    paths.forEach(({ pair, source, target }, i) => {
      const pulse = signal(s.t, i);
      source.hinge.rotation.y = Math.min(source.hinge.rotation.y, -0.8 * pulse.strength);
      const emitter = source.hinge.localToWorld(
        new T.Vector3(0.045, source.height * 0.44, -source.depth * 0.68),
      );
      pair.update(
        emitter,
        cloud.localToWorld(onLeaf(target.x, target.y, target.r, fold, rise)),
        camera,
        pulse.head,
        pulse.strength,
        pulse.glow,
      );
    });
    const firstBook = shelves[1].books[0];
    const clueAnchor = firstBook.group.position.clone();
    clueAnchor.y = shelves[1].board.position.y - 0.68;
    clueAnchor.z += firstBook.depth * 0.54;
    placeLabel(clue, clueAnchor, camera, width, height, portrait ? 0 : s.reason, occupied);
    renderer.render(scene, camera);
  }
  return {
    seek,
    resize(w: number, h: number) {
      width = w;
      height = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      dust.uniforms.pointWidth.value =
        renderer.getPixelRatio() * Math.max(1.6, Math.min(3.8, w / 350));
    },
    setQuality(q: { pixelRatio: number; detail: number }) {
      detail = q.detail;
      renderer.setPixelRatio(q.pixelRatio);
      geo.setDrawRange(0, detail >= 1 ? count : detail >= 0.5 ? 40000 : 14000);
    },
    dispose() {
      const geometry = new Set<T.BufferGeometry>(),
        materials = new Set<T.Material>(),
        textures = new Set<T.Texture>();
      scene.traverse((o) => {
        if (
          o instanceof T.Mesh ||
          o instanceof T.Points ||
          o instanceof T.Line ||
          o instanceof T.Sprite
        ) {
          if (!(o instanceof T.Sprite)) geometry.add(o.geometry);
          for (const m of [o.material].flat()) materials.add(m);
        }
      });
      for (const m of materials) {
        for (const v of Object.values(m)) if (v instanceof T.Texture) textures.add(v);
        m.dispose();
      }
      for (const t of textures) t.dispose();
      for (const g of geometry) g.dispose();
      renderer.dispose();
    },
  };
}
