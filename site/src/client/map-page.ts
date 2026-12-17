import type { Profile, Settings, Version } from '../lib/types.ts';
import type { MapReply } from '../workers/map-data.ts';
import { loadProfile, loadSettings } from '../lib/profile.ts';
import { loadManifest } from '../lib/manifest.ts';
import { inkColors, paperColors, renderMap } from '../components/map/renderer.ts';
import { placeLabels } from '../components/map/labels.ts';

declare global {
  interface Window {
    __pustakMap?: { count: number; highlighted: number };
  }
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
    const image = find<HTMLImageElement>('img');
    const tools = find('[data-controls]');
    const input = find<HTMLInputElement>('input');
    const results = find('[data-results]');
    const list = find('[data-clusters]');
    const summary = find<HTMLDetailsElement>('details');
    stage.hidden = image.hidden = tools.hidden = summary.hidden = true;
    image.removeAttribute('src');
    layer.replaceChildren();
    results.replaceChildren();
    list.replaceChildren();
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
    let hoverToken = 0;
    let searchToken = 0;
    let timer = 0;
    session.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      data.terminate();
      search?.terminate();
      this.renderer?.destroy();
      this.renderer = undefined;
      delete window.__pustakMap;
    }, { once: true });
    const inspect = (id: number) => {
      const token = ++hoverToken;
      clearTimeout(timer);
      detail.textContent = '';
      if (id >= 0) timer = window.setTimeout(() => {
        data.postMessage({ type: 'rows', purpose: 'hover', ids: [id], token });
      }, 85);
    };
    const open = (id: number) => {
      data.postMessage({ type: 'rows', purpose: 'hover', token: ++hoverToken, ids: [id] });
      location.assign(`/book/?id=${id}`);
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
      } else {
        search.postMessage({ type: 'query', q, limit: 6 });
      }
    };
    input.addEventListener('input', query, options);
    data.onerror = () => { status.textContent = 'The map files could not be loaded.'; };
    data.onmessage = ({ data: message }: MessageEvent<MapReply>) => {
      if (session.signal.aborted) return;
      if (message.type === 'error') {
        status.textContent = message.message;
      } else if (message.type === 'rows') {
        if (message.purpose === 'hover') {
          if (message.token === hoverToken) detail.textContent = message.titles[0]?.[1] ?? '';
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
            this.renderer?.fly(id);
          });
          results.append(button);
        }
      } else if (message.type !== 'fallback') {
        for (const cluster of message.clusters) {
          const item = document.createElement('li');
          const swatch = document.createElement('i');
          swatch.setAttribute('aria-hidden', 'true');
          const i = cluster.id % paperColors.length;
          swatch.style.backgroundColor = `light-dark(${paperColors[i]}, ${inkColors[i]})`;
          item.append(swatch, `${cluster.label} (${cluster.count.toLocaleString()})`);
          list.append(item);
        }
        summary.hidden = false;
        stage.hidden = tools.hidden = false;
        const labels = placeLabels(layer, message.clusters);
        try {
          this.renderer = renderMap(canvas, gl, message.points, {
            draw(view, count, highlighted) {
              labels(view);
              window.__pustakMap = { count, highlighted };
            },
            inspect, open,
          });
          this.renderer.setBooks(this.profile?.books.map(book => book.id) ?? []);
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
