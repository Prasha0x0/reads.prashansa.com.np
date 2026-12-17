import { fetchVerified, loadManifest } from '../lib/manifest.ts';
import { readMap } from '../lib/artifacts.ts';
import { getRows } from '../lib/catalogue.ts';
import type { Version } from '../lib/types.ts';
import type { Cluster } from '../components/map/labels.ts';

type Request =
  | { type: 'load'; version: Version | null; interactive: boolean }
  | { type: 'rows'; ids: number[]; token: number; purpose: 'hover' | 'search' };

export type MapReply =
  | { type: 'fallback'; path: string | null }
  | { type: 'layout'; points: Uint16Array; clusters: Cluster[] }
  | { type: 'rows'; token: number; purpose: 'hover' | 'search'; titles: [number, string][] }
  | { type: 'error'; message: string };

const port = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: MapReply, transfer?: Transferable[]): void;
};

async function load(request: Extract<Request, { type: 'load' }>) {
  const manifest = await loadManifest();
  const versions: Version[] = ['open', 'goodreads'];
  const version = request.version && manifest.versions[request.version]
    ? request.version : versions.find(key => manifest.versions[key]?.default);
  const model = version && manifest.versions[version];
  if (!model) throw new Error('No map version is available.');
  const files = Object.values(model.files).flat();
  if (!request.interactive) {
    const png = [...files, ...manifest.catalogue.files].find(file =>
      file.path.startsWith(`${version}/`) && /\/map(?:\.[a-f0-9]{10})?\.png$/.test(file.path));
    if (png) await fetchVerified(png);
    port.postMessage({ type: 'fallback', path: png ? `/models/${png.path}` : null });
  }
  const map = model.files.map?.find(file => file.path.endsWith('.bin'));
  const labels = model.files.clusters?.[0];
  if (!map || !labels) throw new Error('This version has no cluster layout.');
  const [binary, json] = await Promise.all([fetchVerified(map), fetchVerified(labels)]);
  readMap(binary);
  const points = new Uint16Array(binary, 32);
  if (points.length !== manifest.catalogue.n * 3) throw new Error('Map and catalogue sizes differ.');
  const clusters: Cluster[] = JSON.parse(new TextDecoder().decode(json));
  clusters.forEach((cluster, i) => {
    if (cluster.id !== i || typeof cluster.label !== 'string' ||
        !Array.isArray(cluster.center) || cluster.center.length !== 2 ||
        !cluster.center.every(n => Number.isFinite(n) && n >= 0 && n <= 65535)) {
      throw new Error('Invalid map cluster.');
    }
    cluster.count = 0;
  });
  for (let i = 2; i < points.length; i += 3) {
    const cluster = clusters[points[i]];
    if (!cluster) throw new Error('Unknown map cluster.');
    cluster.count++;
  }
  const payload = request.interactive ? points : new Uint16Array(0);
  port.postMessage({ type: 'layout', points: payload, clusters }, [payload.buffer]);
}

port.onmessage = async ({ data }) => {
  if (data.type === 'rows') {
    const rows = await getRows(data.ids).catch(() => undefined);
    const titles: [number, string][] = data.ids.map(id => {
      const row = rows?.get(id);
      return [id, row ? [row.title, row.authors].filter(Boolean).join(', ') : `Book ${id}`];
    });
    port.postMessage({ type: 'rows', purpose: data.purpose, token: data.token, titles });
    return;
  }
  try {
    await load(data);
  } catch (error) {
    port.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Map unavailable.' });
  }
};
