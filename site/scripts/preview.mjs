import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

export const site = fileURLToPath(new URL('../', import.meta.url));
import {routes as pages} from '../site.config.mjs';
export const routes = [...pages, '/404'];
export const themes = ['light', 'dark'];
export const presets = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

export function selected(value, choices, label) {
  if (value === undefined) return choices;
  if (!choices.includes(value)) throw Error(`Choose ${label} from ${choices.join(', ')}.`);
  return [value];
}

export function routeName(route) {
  return route.replaceAll('/', '') || 'home';
}

async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export async function withPreview(work) {
  await access(new URL('../dist/index.html', import.meta.url)).catch(() => {
    throw Error('Build the site first with npm run build.');
  });
  const port = await freePort();
  let inspector = await freePort();
  while (inspector === port) inspector = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const pkg = new URL('../node_modules/wrangler/package.json', import.meta.url);
  const { bin } = JSON.parse(await readFile(pkg, 'utf8'));
  const cli = fileURLToPath(new URL(typeof bin === 'string' ? bin : bin.wrangler, pkg));
  const child = spawn(process.execPath, [cli, 'dev', '--local', '--ip', '127.0.0.1',
    '--port', String(port), '--inspector-port', String(inspector)], {
    cwd: site, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
  });
  let log = '';
  let failure;
  child.on('error', error => { failure = error; });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', chunk => { log = (log + chunk).slice(-12000); });
  }
  function stop(signal = 'SIGTERM') {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  const interrupt = () => { stop(); process.exit(130); };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode) throw Error(`Wrangler stopped.\n${log}`);
      const served = await fetch(origin + '/', { signal: AbortSignal.timeout(2000) })
        .then(async response => response.ok && (await response.text()).includes('<main'))
        .catch(() => false);
      if (served) return await work(origin);
      await delay(200);
    }
    throw Error(`Wrangler did not serve dist.\n${log}`);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    stop();
    await delay(250);
    stop('SIGKILL');
  }
}

export async function withBrowser(work, args = []) {
  return withPreview(async origin => {
    const browser = await chromium.launch({ executablePath: chromium.executablePath(), args }).catch(error => {
      throw Error(`Cannot start Chromium. Run npx playwright install --with-deps chromium.\n${error.message}`);
    });
    try { return await work(origin, browser); }
    finally { await browser.close(); }
  });
}
