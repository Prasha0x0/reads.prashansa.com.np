import type { Profile, Settings, Version } from '../lib/types.ts';
import type { MapReply } from '../workers/map-data.ts';
import { loadProfile, loadSettings } from '../lib/profile.ts';
import { loadManifest } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { inkColors, paperColors, renderMap } from '../components/map/renderer.ts';
import { placeLabels, type Cluster } from '../components/map/labels.ts';
import { toScreen, type View } from '../components/map/picking.ts';

declare global {
  interface Window {
    __pustakMap?: { count: number; highlighted: number };
  }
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
  private renderer?: ReturnType<typeof renderMap>;
  private profile?: Profile;
  private version?: Version | null;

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
    const find = <T extends HTMLElement>(selector: string) => this.querySelector<T>(selector)!;
    const canvas = find<HTMLCanvasElement>('canvas');
    const stage = find('[data-stage]');
    const layer = find('[data-labels]');
    const status = find('[data-status]');
    const detail = find('[data-book]');
    const marker = find('[data-selected]');
    const image = find<HTMLImageElement>('#map-fallback');
    const tools = find('[data-controls]');
    const input = find<HTMLInputElement>('input');
    const results = find('[data-results]');
    const list = find('[data-clusters]');
    const summary = find<HTMLDetailsElement>('[data-cluster-list]');
    stage.hidden = image.hidden = tools.hidden = summary.hidden = marker.hidden = true;
    image.removeAttribute('src');
    layer.replaceChildren();
    results.replaceChildren();
    list.replaceChildren();
    detail.removeAttribute('data-cluster-detail');
    input.value = detail.textContent = '';
    status.textContent = 'Loading the taste map.';
    const gl = canvas.getContext('webgl2', { depth: true, alpha: true });
    if (!gl) {
      void loadManifest().then(manifest => {
        if (session.signal.aborted) return;
        const model = version ? manifest.versions[version] :
          Object.values(manifest.versions).find(entry => entry?.default);
        const png = model?.files.map_png?.[0] ?? model?.files.map?.find(file => file.path.endsWith('.png'));
        if (!png) {
          status.textContent = 'This browser cannot draw the interactive map. This version has no static image.';
          return;
        }
        image.addEventListener('load', () => {
          image.hidden = false;
          status.textContent = 'Static view of the taste map.';
        }, { once: true, ...options });
        image.addEventListener('error', () => {
          status.textContent = 'The static map could not be loaded.';
        }, { once: true, ...options });
        image.src = `/models/${png.path}`;
      }).catch(() => {
        if (!session.signal.aborted) status.textContent = 'The map files could not be loaded.';
      });
      return;
    }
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

    input.addEventListener('input', () => {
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
    }, options);
    data.onerror = () => { status.textContent = 'The map files could not be loaded.'; };
    data.onmessage = ({ data: message }: MessageEvent<MapReply>) => {
      if (session.signal.aborted) return;
      if (message.type === 'error') {
        status.textContent = message.message;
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
      } else if (message.type !== 'fallback') {
        points = message.points;
        for (const cluster of message.clusters) clusters.set(cluster.id, cluster);
        const nearest = representatives(points, clusters);
        const zoomTo = (id: number) => {
          const cluster = clusters.get(id);
          if (cluster) void selectCluster(cluster, nearest.get(id)?.map(book => book.id) ?? []);
        };
        for (const cluster of message.clusters) {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          const swatch = document.createElement('i');
          swatch.setAttribute('aria-hidden', 'true');
          const i = cluster.id % paperColors.length;
          swatch.style.backgroundColor = `light-dark(${paperColors[i]}, ${inkColors[i]})`;
          button.append(swatch, `${cluster.label} (${cluster.count.toLocaleString()})`);
          button.addEventListener('click', () => zoomTo(cluster.id), options);
          item.append(button);
          list.append(item);
        }
        summary.hidden = false;
        stage.hidden = tools.hidden = false;
        const labels = placeLabels(layer, message.clusters, zoomTo);
        const drawMap = () => {
          this.renderer?.destroy();
          this.renderer = renderMap(canvas, gl, message.points, {
            draw(current, count, highlighted) {
              view = current;
              labels(current);
              positionMarker();
              window.__pustakMap = { count, highlighted };
            },
            inspect, open: selectBook,
          });
          this.renderer.setBooks(this.profile?.books.map(book => book.id) ?? []);
        };
        try {
          drawMap();
          for (const button of this.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
            button.addEventListener('click', () => {
              canvas.dispatchEvent(new KeyboardEvent('keydown', { key: button.dataset.zoom }));
            }, options);
          }
          find('[data-reset]').addEventListener('click', () => {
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
          status.textContent = '';
        } catch {
          stage.hidden = tools.hidden = true;
          status.textContent = 'The interactive map could not be drawn.';
        }
      }
    };
    data.postMessage({ type: 'load', version, interactive: true });
  }
}

if (!customElements.get('pustak-map')) customElements.define('pustak-map', PustakMap);
