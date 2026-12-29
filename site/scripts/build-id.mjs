import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

let commit = process.env.BUILD_COMMIT;
if (!commit) {
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    commit = (await readFile(new URL('../source-revision', import.meta.url), 'utf8')).trim();
  }
}
if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw Error('Expected a full source commit');
await writeFile('dist/build.json', JSON.stringify({commit, domain: 'pustak.prashansa.com.np'}) + '\n');
