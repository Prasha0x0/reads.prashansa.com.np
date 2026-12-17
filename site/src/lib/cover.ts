export function coverUrl(coverId: number, size: 'S' | 'M' | 'L' = 'M'): string {
  if (!Number.isSafeInteger(coverId) || coverId <= 0) throw new RangeError('Invalid cover id.');
  return `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg?default=false`;
}

export function coverColour(title: string): string {
  let hash = 2166136261;
  for (const letter of title.normalize('NFKC')) {
    hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619);
  }
  return `hsl(${(hash >>> 0) % 360}, 30%, 84%)`;
}

function xml(text: string): string {
  return text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function titleLines(title: string): string[] {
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
  const lines = titleLines(title).map((line, index) =>
    `<text x="24" y="${95 + index * 29}" font-size="23"${
      line.length > 16 ? ' textLength="188" lengthAdjust="spacingAndGlyphs"' : ''
    }>${xml(line)}</text>`
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
<title>${xml(title)}</title>
<rect width="240" height="360" fill="${coverColour(title)}"/>
<path d="M10 0v360M24 52h192M24 278h192" fill="none" stroke="#41554a"/>
<g fill="#192820" font-family="serif">${lines.join('')}
<text x="24" y="310" font-size="15"${
    author.length > 22 ? ' textLength="188" lengthAdjust="spacingAndGlyphs"' : ''
  }>${xml(author)}</text></g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
