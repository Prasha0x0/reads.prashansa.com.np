// Run from site/ after publishing a scoreboard. Keep the site independently buildable.
import {readFile, writeFile} from 'node:fs/promises';
const board = await readFile(new URL('../../SCOREBOARD.md', import.meta.url), 'utf8');
const tracks = {};
for (const track of ['open', 'goodreads']) {
  const rows = board.split('## '+track+'\n')[1].split('\n## ')[0].split('\n')
    .filter(line => line.startsWith('| ')).map(line => line.slice(1,-1).split('|').map(s=>s.trim()))
    .filter(row => ['baseline','candidate'].includes(row[1]) && !row[0].includes('(cold_items)') && Number.isFinite(Number(row[3])));
  tracks[track] = rows.map(row => {
    const pair = row[5].match(/^([\d.e+-]+) \[([\d.e+-]+), ([\d.e+-]+)\]$/);
    if(!pair) throw Error('Missing paired interval for '+row[0]);
    return {model:row[0],ndcg:+row[3],reference:row[4],delta:+pair[1],low:+pair[2],high:+pair[3],recall:+row[8],readers:+row[10]};
  });
}
await writeFile(new URL('../src/data/paper-tables.json',import.meta.url),JSON.stringify(tracks,null,2)+'\n');
