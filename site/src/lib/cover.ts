export function coverUrl(coverId: number, size: 'S' | 'M' | 'L' = 'M'): string {
  if (!Number.isSafeInteger(coverId) || coverId <= 0) throw new RangeError('Invalid cover id.');
  return `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg?default=false`;
}

function hue(title: string) {
  let hash = 2166136261;
  for (const letter of title.normalize('NFKC')) {
    hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619);
  }
  return (hash >>> 0) % 360;
}

export function coverColour(title: string): string {
  return `hsl(${hue(title)}, 19%, 83%)`;
}

function xml(text: string): string {
  return text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function linesOf(title: string) {
  const lines: string[] = [];
  let line = '';
  for (const word of title.trim().split(/\s+/u)) {
    if (line && (line + ' ' + word).length > 16) {
      lines.push(line);
      line = '';
    }
    line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  if (lines.length > 5) return [...lines.slice(0, 4), `${lines[4]}…`];
  return lines;
}

export function typographicCover(title: string, author: string): string {
  const lines = linesOf(title).map((line, i) =>
    `<text x="22" y="${79 + i * 30}" font-size="25"${
      line.length > 16 ? ' textLength="192" lengthAdjust="spacingAndGlyphs"' : ''
    }>${xml(line)}</text>`,
  );
  const credit = author.length > 27 ? author.slice(0, 26) + '…' : author;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
<title>${xml(title)}</title>
<style>
rect{fill:${coverColour(title)}}g{fill:#292922}path{stroke:#75756b}
@media(prefers-color-scheme:dark){rect{fill:hsl(${hue(title)},13%,27%)}g{fill:#f6f2e7}path{stroke:#a6a198}}
</style>
<rect width="240" height="360"/>
<path d="M9 0v360M22 275h194" fill="none"/>
<g font-family="Georgia,serif">${lines.join('')}
<text x="22" y="308" font-family="sans-serif" font-size="18"${
    credit.length > 18 ? ' textLength="192" lengthAdjust="spacingAndGlyphs"' : ''
  }>${xml(credit)}</text></g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
