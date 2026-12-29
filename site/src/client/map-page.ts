import type { Profile, Settings, Version } from '../lib/types.ts';
import type { MapReply } from '../workers/map-data.ts';
import { subjectLabel } from '../lib/book-display.ts';
import { loadProfile, loadSettings } from '../lib/profile.ts';
import { fetchVerified, loadManifest } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { placeLabels, type Cluster } from '../components/map/labels.ts';
import { extent, toScreen, type View } from '../components/map/picking.ts';

type RendererModule = typeof import('../components/map/renderer.ts');

declare global {
  interface Window {
    __pustakMap?: { count: number; highlighted: number };
  }
}

function displayCluster(cluster: Cluster): Cluster {
  return {
    ...cluster,
    label: subjectLabel(cluster.label) || `Cluster ${cluster.id + 1}`,
    terms: [...new Set([cluster.label, ...(cluster.terms ?? [])].filter(Boolean))],
  };
}

function representatives(points: Uint16Array, clusters: Map<number, Cluster>) {
  const nearest = new Map<number, { id: number; distance: number }[]>();
  for (let offset = 0; offset < points.length; offset += 3) {
    const cluster = clusters.get(points[offset + 2]);
    if (!cluster) continue;
    let books = nearest.get(cluster.id);
    if (!books) {
      books = [];
      nearest.set(cluster.id, books);
    }
    const distance = (points[offset] - cluster.center[0]) ** 2 +
      (points[offset + 1] - cluster.center[1]) ** 2;
    if (books.length === 3 && distance >= books[2].distance) continue;
    const index = books.findIndex(book => book.distance > distance);
    books.splice(index < 0 ? books.length : index, 0, { id: offset / 3, distance });
    if (books.length > 3) books.pop();
  }
  return nearest;
}

class PustakMap extends HTMLElement {
  private lifetime?: AbortController;
  private session?: AbortController;
  private renderer?: ReturnType<RendererModule['renderMap']>;
  private profile?: Profile;
  private version?: Version | null;

  private find<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.querySelector<T>(selector)!;
  }

  connectedCallback() {
    if (this.lifetime) return;
    const lifetime = this.lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    const updateProfile = (profile: Profile) => {
      this.profile = profile;
      this.renderer?.setBooks(profile.books.map(book => book.id));
    };
    const updateVersion = (settings: Pick<Settings, 'version'>) => {
      if (settings.version === this.version) return;
      this.version = settings.version;
      this.start(settings.version);
    };
    document.addEventListener('pustak:profile-changed', event => {
      updateProfile((event as CustomEvent<Profile>).detail);
    }, options);
    document.addEventListener('pustak:settings-changed', event => {
      updateVersion((event as CustomEvent<Settings>).detail);
    }, options);
    void loadProfile().then(profile => {
      if (!lifetime.signal.aborted && !this.profile) updateProfile(profile);
    }).catch(() => {});
    void loadSettings().catch(() => ({ version: null })).then(settings => {
      if (!lifetime.signal.aborted && this.version === undefined) updateVersion(settings);
    });
  }

  disconnectedCallback() {
    this.lifetime?.abort();
    this.session?.abort();
    this.lifetime = undefined;
    this.version = undefined;
    this.profile = undefined;
  }

  private start(version: Version | null) {
    this.session?.abort();
    const session = this.session = new AbortController();
    const options = { signal: session.signal };
    const canvas = this.find<HTMLCanvasElement>('canvas');
    const stage = this.find('[data-stage]');
    const layer = this.find('[data-labels]');
    const status = this.find('[data-status]');
    const detail = this.find('[data-book]');
    const image = this.find<HTMLImageElement>('#map-fallback');
    const explore = this.find<HTMLButtonElement>('[data-explore]');
    const tools = this.find('[data-controls]');
    const input = this.find<HTMLInputElement>('input');
    const params = new URLSearchParams(location.search);
    let requested = ['book', 'id', 'search', 'q'].some(key => params.has(key));
    let staticOnly = typeof WebGL2RenderingContext === 'undefined';
    this.toggleAttribute('data-preview-only', staticOnly);
    let previewReady = false;
    let started = false;
    let interactive = false;
    let pendingCluster: number | undefined;
    let resize: ResizeObserver | undefined;
    session.signal.addEventListener('abort', () => resize?.disconnect(), { once: true });

    canvas.hidden = image.hidden = true;
    explore.hidden = tools.hidden = staticOnly;
    stage.toggleAttribute('data-static-only', staticOnly);
    this.find('[data-cluster-list]').hidden = this.find('[data-selected]').hidden = true;
    image.removeAttribute('src');
    layer.replaceChildren();
    this.find('[data-results]').replaceChildren();
    this.find('[data-clusters]').replaceChildren();
    detail.removeAttribute('data-cluster-detail');
    input.value = detail.textContent = '';
    for (const button of this.querySelectorAll<HTMLButtonElement>('[data-zoom], [data-reset]')) {
      button.disabled = true;
    }
    status.textContent = 'Loading the taste map.';

    const keepStatic = (message: string) => {
      staticOnly = true;
      resize?.disconnect();
      layer.replaceChildren();
      canvas.hidden = explore.hidden = tools.hidden = true;
      this.find('[data-cluster-list]').hidden = true;
      stage.setAttribute('data-static-only', '');
      status.textContent = message;
    };

    const activate = () => {
      requested = true;
      if (!previewReady || started || staticOnly || session.signal.aborted) return;
      started = true;
      const gl = canvas.getContext('webgl2', { depth: true, alpha: true });
      if (!gl) {
        keepStatic(image.hidden
          ? 'This browser cannot draw the interactive map. This version has no static image.'
          : 'Static view of the taste map.');
        return;
      }
      status.textContent = 'Loading the interactive map.';
      void import('../components/map/renderer.ts').then(module => {
        if (session.signal.aborted) return;
        this.startRenderer(version, session, gl, module, () => {
          interactive = true;
          resize?.disconnect();
        }, zoomTo => {
          if (document.activeElement === explore) canvas.focus({ preventScroll: true });
          image.hidden = explore.hidden = true;
          status.textContent = '';
          if (pendingCluster !== undefined) zoomTo(pendingCluster);
        }, keepStatic);
      }).catch(() => {
        if (!session.signal.aborted) keepStatic('The interactive map could not be drawn.');
      });
    };
    stage.addEventListener('pointerdown', activate, options);
    stage.addEventListener('wheel', activate, { ...options, passive: true });
    stage.addEventListener('focusin', activate, options);
    explore.addEventListener('click', activate, options);
    input.addEventListener('focus', activate, options);
    input.addEventListener('pointerdown', activate, options);
    input.addEventListener('input', activate, options);

    const finishPreview = () => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (session.signal.aborted) return;
        previewReady = true;
        if (requested) activate();
      }));
    };

    void loadManifest().then(manifest => {
      if (session.signal.aborted) return;
      const selected = version && manifest.versions[version] ? version :
        (Object.keys(manifest.versions) as Version[]).find(key => manifest.versions[key]?.default);
      const model = selected ? manifest.versions[selected] : undefined;
      const png = model?.files.map_png?.[0] ?? model?.files.map?.find(file => file.path.endsWith('.png'))
        ?? (model && [...Object.values(model.files).flat(), ...manifest.catalogue.files].find(file =>
          file.path.startsWith(`${selected}/`) && /\/map(?:\.[a-f0-9]{10})?\.png$/.test(file.path)));
      if (png) {
        image.addEventListener('load', () => {
          image.hidden = false;
          status.textContent = 'Static view of the taste map.';
          finishPreview();
        }, { once: true, ...options });
        image.addEventListener('error', () => {
          status.textContent = 'The static map could not be loaded.';
          finishPreview();
        }, { once: true, ...options });
        image.src = `/models/${png.path}`;
      } else {
        status.textContent = staticOnly
          ? 'This browser cannot draw the interactive map. This version has no static image.'
          : 'This version has no static image.';
        finishPreview();
      }

      const labels = model?.files.clusters?.[0];
      if (staticOnly || !labels) return;
      void fetchVerified(labels).then(bytes => {
        if (session.signal.aborted || staticOnly || interactive) return;
        const clusters: Cluster[] = JSON.parse(new TextDecoder().decode(bytes));
        const position = placeLabels(layer, clusters.map(displayCluster), id => {
          pendingCluster = id;
          activate();
        });
        const layout = () => position({
          width: stage.clientWidth, height: stage.clientHeight,
          x: extent / 2, y: extent / 2, zoom: 1,
        });
        layout();
        resize = new ResizeObserver(layout);
        resize.observe(stage);
      }).catch(() => {
        // The image and its Explore control also work without preview labels.
      });
    }).catch(() => {
      if (!session.signal.aborted) keepStatic('The map files could not be loaded.');
    });
  }

  private startRenderer(
    version: Version | null,
    session: AbortController,
    gl: WebGL2RenderingContext,
    { inkColors, paperColors, renderMap }: RendererModule,
    replacePreviewLabels: () => void,
    firstDraw: (zoomTo: (id: number) => void) => void,
    fail: (message: string) => void,
  ) {
    const options = { signal: session.signal };
    const canvas = this.find<HTMLCanvasElement>('canvas');
    const layer = this.find('[data-labels]');
    const status = this.find('[data-status]');
    const detail = this.find('[data-book]');
    const marker = this.find('[data-selected]');
    const input = this.find<HTMLInputElement>('input');
    const results = this.find('[data-results]');
    const list = this.find('[data-clusters]');
    const data = new Worker(new URL('../workers/map-data.ts', import.meta.url), { type: 'module' });
    let search: Worker | undefined;
    let token = 0;
    let searchToken = 0;
    let timer = 0;
    let selected = -1;
    let points: Uint16Array | undefined;
    let view: View | undefined;
    const clusters = new Map<number, Cluster>();
    session.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      data.terminate();
      search?.terminate();
      this.renderer?.destroy();
      this.renderer = undefined;
      delete window.__pustakMap;
    }, { once: true });

    const positionMarker = () => {
      marker.hidden = true;
      if (!view || !points || selected < 0) return;
      const [x, y] = toScreen(view, points[selected * 3], points[selected * 3 + 1]);
      if (x < 0 || y < 0 || x > view.width || y > view.height) return;
      marker.style.left = `${x}px`;
      marker.style.top = `${y}px`;
      marker.hidden = false;
    };
    const showBook = (id: number, title: string, authors: string) => {
      const name = document.createElement('strong');
      name.dir = 'auto';
      name.textContent = title;
      const credit = document.createElement('p');
      credit.dir = 'auto';
      credit.textContent = authors || 'Author unlisted';
      const link = document.createElement('a');
      link.href = `/book/?id=${id}`;
      link.textContent = 'Open book';
      link.className = 'button';
      detail.replaceChildren(name, credit, link);
      const cluster = points && clusters.get(points[id * 3 + 2]);
      if (cluster) {
        const description = document.createElement('details');
        const heading = document.createElement('summary');
        heading.textContent = `${cluster.label} · ${cluster.count.toLocaleString()} books`;
        const terms = document.createElement('p');
        terms.textContent = (cluster.terms ?? [cluster.label]).join(' · ');
        description.append(heading, terms);
        detail.append(description);
      }
    };
    const selectBook = async (id: number) => {
      if (!points || id < 0 || id * 3 >= points.length) return;
      selected = id;
      clearTimeout(timer);
      const request = ++token;
      positionMarker();
      detail.removeAttribute('data-cluster-detail');
      detail.textContent = 'Looking up the selected book.';
      try {
        const { built } = await loadManifest();
        const rows = await lookup({ kind: 'rows', ids: [id] }, built);
        if (session.signal.aborted || request !== token) return;
        const row = rows.get(id);
        if (row) showBook(id, row.title, row.authors);
        else detail.textContent = 'This book could not be found in the catalogue.';
      } catch {
        if (!session.signal.aborted && request === token) detail.textContent = 'Book details could not load.';
      }
    };
    const selectCluster = async (cluster: Cluster, ids: number[]) => {
      clearTimeout(timer);
      const request = ++token;
      selected = ids[0] ?? -1;
      detail.setAttribute('data-cluster-detail', '');
      const subject = document.createElement('strong');
      subject.dir = 'auto';
      subject.textContent = cluster.label;
      subject.title = cluster.terms?.join(' · ') ?? cluster.label;
      const count = document.createElement('p');
      count.textContent = `${cluster.count.toLocaleString()} ${cluster.count === 1 ? 'book' : 'books'}`;
      detail.replaceChildren(subject, count);
      positionMarker();
      if (!ids.length) return;
      this.renderer?.fly(selected);
      try {
        const { built } = await loadManifest();
        const rows = await lookup({ kind: 'rows', ids }, built);
        if (session.signal.aborted || request !== token) return;
        const titles = document.createElement('ul');
        titles.setAttribute('aria-label', 'Representative titles');
        for (const id of ids) {
          const row = rows.get(id);
          if (!row?.title) continue;
          const item = document.createElement('li');
          const link = document.createElement('a');
          link.dir = 'auto';
          link.href = `/book/?id=${id}`;
          link.textContent = row.title;
          item.append(link);
          titles.append(item);
        }
        if (titles.childElementCount) detail.append(titles);
      } catch {
        if (!session.signal.aborted && request === token) {
          const notice = document.createElement('p');
          notice.textContent = 'Representative titles could not load.';
          detail.append(notice);
        }
      }
    };
    const inspect = (id: number) => {
      if (selected >= 0 || detail.hasAttribute('data-cluster-detail')) return;
      clearTimeout(timer);
      const request = ++token;
      detail.textContent = '';
      if (id >= 0) timer = window.setTimeout(() => {
        data.postMessage({ type: 'rows', purpose: 'hover', ids: [id], token: request });
      }, 85);
    };

    const query = () => {
      ++searchToken;
      results.replaceChildren();
      const q = input.value.trim();
      if (!q) return;
      if (!search) {
        search = new Worker(new URL('../workers/search.ts', import.meta.url), { type: 'module' });
        search.onmessage = ({ data: message }) => {
          const current = input.value.trim();
          if (!current) return;
          if (message.type === 'ready') {
            search?.postMessage({ type: 'query', q: current, limit: 6 });
          } else if (message.type === 'results' && message.q === current) {
            const ids = message.hits.map((hit: { id: number }) => hit.id);
            data.postMessage({ type: 'rows', purpose: 'search', token: ++searchToken, ids });
          }
        };
        search.onerror = () => { status.textContent = 'Book search is unavailable.'; };
        search.postMessage({ type: 'init' });
      } else search.postMessage({ type: 'query', q, limit: 6 });
    };
    const failed = (message: string) => {
      if (session.signal.aborted) return;
      session.abort();
      fail(message);
    };
    data.onerror = () => failed('The map files could not be loaded.');
    data.onmessage = ({ data: message }: MessageEvent<MapReply>) => {
      if (session.signal.aborted) return;
      if (message.type === 'error') {
        failed(message.message);
      } else if (message.type === 'rows') {
        if (message.purpose === 'hover') {
          if (message.token === token && selected < 0) detail.textContent = message.titles[0]?.[1] ?? '';
          return;
        }
        if (message.token !== searchToken) return;
        results.replaceChildren();
        if (!message.titles.length) results.textContent = 'No matching books.';
        for (const [id, title] of message.titles) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = title;
          button.addEventListener('click', () => {
            input.value = title;
            ++searchToken;
            results.replaceChildren();
            void selectBook(id);
            this.renderer?.fly(id);
          });
          results.append(button);
        }
      } else if (message.type === 'layout') {
        points = message.points;
        for (const cluster of message.clusters) clusters.set(cluster.id, displayCluster(cluster));
        const nearest = representatives(points, clusters);
        const zoomTo = (id: number) => {
          const cluster = clusters.get(id);
          if (cluster) void selectCluster(cluster, nearest.get(id)?.map(book => book.id) ?? []);
        };
        for (const cluster of clusters.values()) {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.title = cluster.terms?.join(' · ') ?? cluster.label;
          const swatch = document.createElement('i');
          swatch.setAttribute('aria-hidden', 'true');
          const i = cluster.id % paperColors.length;
          swatch.style.backgroundColor = `light-dark(${paperColors[i]}, ${inkColors[i]})`;
          button.append(swatch, `${cluster.label} (${cluster.count.toLocaleString()})`);
          button.addEventListener('click', () => zoomTo(cluster.id), options);
          item.append(button);
          list.append(item);
        }
        replacePreviewLabels();
        canvas.hidden = false;
        const focused = layer.contains(document.activeElement)
          ? (document.activeElement as HTMLElement).dataset.cluster : undefined;
        if (focused !== undefined) canvas.focus({ preventScroll: true });
        const labels = placeLabels(layer, [...clusters.values()], zoomTo);
        let drawn = false;
        const drawMap = () => {
          this.renderer?.destroy();
          this.renderer = renderMap(canvas, gl, message.points, {
            draw: (current, count, highlighted) => {
              view = current;
              const books: [number, number][] = [];
              for (const book of this.profile?.books ?? []) {
                const offset = book.id * 3;
                if (offset < 0 || offset + 1 >= message.points.length) continue;
                const [x, y] = toScreen(current, message.points[offset], message.points[offset + 1]);
                books.push([x, y]);
              }
              labels(current, books);
              positionMarker();
              window.__pustakMap = { count, highlighted };
              if (!drawn) {
                drawn = true;
                firstDraw(zoomTo);
                if (focused !== undefined && document.activeElement === canvas) {
                  layer.querySelector<HTMLButtonElement>(`[data-cluster="${focused}"]`)
                    ?.focus({ preventScroll: true });
                }
              }
            },
            inspect, open: selectBook,
          });
          this.renderer.setBooks(this.profile?.books.map(book => book.id) ?? []);
        };
        try {
          drawMap();
          this.find('[data-cluster-list]').hidden = false;
          for (const button of this.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
            button.disabled = false;
            button.addEventListener('click', () => {
              canvas.dispatchEvent(new KeyboardEvent('keydown', { key: button.dataset.zoom }));
            }, options);
          }
          const reset = this.find<HTMLButtonElement>('[data-reset]');
          reset.disabled = false;
          reset.addEventListener('click', () => {
            selected = -1;
            clearTimeout(timer);
            ++token;
            ++searchToken;
            input.value = detail.textContent = '';
            detail.removeAttribute('data-cluster-detail');
            results.replaceChildren();
            marker.hidden = true;
            drawMap();
          }, options);
          input.addEventListener('input', query, options);
          if (input.value) query();
        } catch {
          failed('The interactive map could not be drawn.');
        }
      }
    };
    data.postMessage({ type: 'load', version, interactive: true });
  }
}

if (!customElements.get('pustak-map')) customElements.define('pustak-map', PustakMap);
