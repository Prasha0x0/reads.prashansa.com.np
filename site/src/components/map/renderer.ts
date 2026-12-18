import { extent, PickingGrid, pixelsPerUnit, toWorld } from './picking.ts';
import type { Point, View } from './picking.ts';

export const paperColors = ['#81613e', '#506e91', '#956177', '#78713d', '#736290', '#39767b'];
export const inkColors = ['#deb78e', '#97b9df', '#dfa5bd', '#cabe83', '#baacd8', '#88c5c7'];

const vertex = `#version 300 es
layout(location=0) in vec3 point;
layout(location=1) in float reader;
uniform vec2 center, scale;
uniform float size, ratio;
uniform vec3 palette[6];
out mediump vec3 color;
flat out mediump int outlined;
void main() {
  vec2 position = (point.xy / 65535.0 - center) * scale;
  gl_Position = vec4(position, -0.5 * reader, 1.0);
  gl_PointSize = (size + reader * 12.0) * ratio;
  color = palette[int(point.z) % 6];
  outlined = int(reader);
}`;

const fragment = `#version 300 es
precision mediump float;
in mediump vec3 color;
flat in mediump int outlined;
out vec4 pixel;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  if (outlined != 0) {
    float distanceToCenter = abs(p.x) + abs(p.y);
    if (distanceToCenter > 0.5) discard;
    pixel = vec4(distanceToCenter > 0.32 ? vec3(0.1) : vec3(1.0), 1.0);
  } else {
    if (dot(p, p) > 0.25) discard;
    pixel = vec4(color, 1.0);
  }
}`;

function makeProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()!;
  try {
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'Map shader failed');
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Map program failed');
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

function rgb(hex: string) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

interface Callbacks {
  draw(view: View, count: number, highlighted: number): void;
  inspect(id: number): void;
  open(id: number): void;
}

export function renderMap(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext,
                          points: Uint16Array, callbacks: Callbacks) {
  const grid = new PickingGrid(points);
  const program = makeProgram(gl);
  const buffers = [gl.createBuffer(), gl.createBuffer()];
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const flags = new Uint8Array(points.length / 3);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, false, 6, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers[1]);
  gl.bufferData(gl.ARRAY_BUFFER, flags, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 1, gl.UNSIGNED_BYTE, false, 1, 0);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const loc = {
    center: uniform('center'), scale: uniform('scale'), size: uniform('size'),
    ratio: uniform('ratio'), palette: uniform('palette[0]'),
  };
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const view: View = { width: 1, height: 1, x: extent / 2, y: extent / 2, zoom: 1 };
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let flight: { start: number; x: number; y: number; zoom: number; id: number } | undefined;
  let frame = 0;
  let highlighted = 0;
  let selected = -1;
  function select(id: number) {
    if (id !== selected) {
      selected = id;
      callbacks.inspect(id);
    }
  }
  function invalidate() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    view.width = canvas.clientWidth;
    view.height = canvas.clientHeight;
    if (!view.width || !view.height) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(view.width * ratio);
    const height = Math.round(view.height * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (flight) {
      const t = reduced.matches ? 1 : Math.min(1, (now - flight.start) / 220);
      const f = 1 - (1 - t) ** 3;
      view.x = flight.x + f * (points[flight.id * 3] - flight.x);
      view.y = flight.y + f * (points[flight.id * 3 + 1] - flight.y);
      view.zoom = flight.zoom + f * (Math.max(8, flight.zoom) - flight.zoom);
      if (t < 1) invalidate();
      else flight = undefined;
    }
    const theme = document.documentElement.dataset.theme;
    const dark = theme === 'dark' || (theme !== 'light' && systemDark.matches);
    const span = extent * pixelsPerUnit(view) * 2;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.uniform2f(loc.center, view.x / extent, view.y / extent);
    gl.uniform2f(loc.scale, span / view.width, span / view.height);
    gl.uniform1f(loc.size, Math.min(8, 2 + Math.log2(view.zoom)));
    gl.uniform1f(loc.ratio, ratio);
    gl.uniform3fv(loc.palette, (dark ? inkColors : paperColors).flatMap(rgb));
    gl.drawArrays(gl.POINTS, 0, flags.length);
    callbacks.draw(view, flags.length, highlighted);
  }

  function move(from: Point, to: Point, factor = 1) {
    flight = undefined;
    select(-1);
    const before = toWorld(view, ...from);
    view.zoom = Math.min(128, Math.max(1, view.zoom * factor));
    const after = toWorld(view, ...to);
    view.x = Math.min(extent, Math.max(0, view.x + before[0] - after[0]));
    view.y = Math.min(extent, Math.max(0, view.y + before[1] - after[1]));
    invalidate();
  }
  function local(event: MouseEvent): Point {
    const box = canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }
  const contacts = new Map<number, Point>();
  let origin: Point = [0, 0];
  let dragged = false;
  const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || contacts.size >= 2) return;
    const p = local(event);
    flight = undefined;
    dragged = contacts.size > 0;
    origin = p;
    contacts.set(event.pointerId, p);
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
    select(grid.nearest(view, ...p, 10));
  }, options);
  canvas.addEventListener('pointermove', event => {
    const p = local(event);
    const prev = contacts.get(event.pointerId);
    if (!prev) {
      if (!contacts.size) select(grid.nearest(view, ...p, 8));
      return;
    }
    const other = [...contacts].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      move(mid(prev, other), mid(p, other), distance(p, other) / Math.max(1, distance(prev, other)));
    } else {
      if (!dragged && distance(origin, p) <= 5) return;
      move(prev, p);
    }
    dragged = true;
    contacts.set(event.pointerId, p);
  }, options);
  canvas.addEventListener('pointerup', event => {
    if (!contacts.delete(event.pointerId)) return;
    const p = local(event);
    if (!dragged && distance(p, origin) <= 5) {
      const id = grid.nearest(view, ...p, 12);
      if (id >= 0) callbacks.open(id);
    }
  }, options);
  canvas.addEventListener('lostpointercapture', event => {
    if (contacts.delete(event.pointerId)) dragged = true;
  }, options);
  canvas.addEventListener('pointerleave', () => {
    if (!contacts.size) select(-1);
  }, options);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const p = local(event);
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.height : 1;
    move(p, p, Math.exp(-0.002 * unit * event.deltaY));
  }, { ...options, passive: false });
  canvas.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const center: Point = [view.width / 2, view.height / 2];
    const step = Math.min(view.width, view.height) / 8;
    const dest: Point = [...center];
    let zoom = 1;
    switch (event.key) {
      case 'ArrowLeft': dest[0] += step; break;
      case 'ArrowRight': dest[0] -= step; break;
      case 'ArrowUp': dest[1] += step; break;
      case 'ArrowDown': dest[1] -= step; break;
      case '+': case '=': zoom = 1.5; break;
      case '-': zoom = 1 / 1.5; break;
      case 'Enter': {
        event.preventDefault();
        const id = selected >= 0 ? selected : grid.nearest(view, ...center, 12);
        if (id >= 0) callbacks.open(id);
        return;
      }
      default: return;
    }
    event.preventDefault();
    move(center, dest, zoom);
    select(grid.nearest(view, ...center, 12));
  }, options);

  const resize = new ResizeObserver(invalidate);
  resize.observe(canvas);
  const themeObserver = new MutationObserver(invalidate);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  systemDark.addEventListener('change', invalidate, options);
  function watchRatio() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      invalidate();
      watchRatio();
    }, { ...options, once: true });
  }
  watchRatio();
  invalidate();
  return {
    fly(id: number) {
      if (id < 0 || id >= flags.length) return;
      flight = { start: performance.now(), x: view.x, y: view.y, zoom: view.zoom, id };
      select(id);
      canvas.focus({ preventScroll: true });
      invalidate();
    },
    setBooks(ids: Iterable<number>) {
      flags.fill(0);
      highlighted = 0;
      for (const id of ids) {
        if (Number.isInteger(id) && id >= 0 && id < flags.length && !flags[id]) {
          flags[id] = 1;
          highlighted++;
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[1]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, flags);
      invalidate();
    },
    destroy() {
      cancelAnimationFrame(frame);
      controller.abort();
      resize.disconnect();
      themeObserver.disconnect();
      gl.deleteVertexArray(vao);
      buffers.forEach(buffer => gl.deleteBuffer(buffer));
      gl.deleteProgram(program);
    },
  };
}
