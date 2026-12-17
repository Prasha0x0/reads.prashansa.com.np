import assert from 'node:assert/strict';
import test from 'node:test';
import { coverUrl, typographicCover } from '../../src/lib/cover.ts';

test('cover_fallback_svg', () => {
  const uri = typographicCover('River & <Rain>', 'A. "Rai"');
  assert.match(uri, /^data:image\/svg\+xml[^,]*,/);
  const svg = decodeURIComponent(uri.slice(uri.indexOf(',') + 1));
  assert.match(svg, /River &amp; &lt;Rain&gt;/);
  assert.match(svg, /A\. &quot;Rai&quot;/);
  assert.ok(!svg.includes('<Rain>'));
});

test('cover_url_requests_a_missing_image_error', () => {
  assert.equal(coverUrl(123, 'M'), 'https://covers.openlibrary.org/b/id/123-M.jpg?default=false');
});
