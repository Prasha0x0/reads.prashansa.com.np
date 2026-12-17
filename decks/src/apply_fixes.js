// Apply a fixes part to a seed: replace slides by title, then insert slides after a title.
// A fixes part is decks/src/parts/<name>.js with { replace: {title: slide}, insertAfter: {title: [slides]} }.
// Fails loudly when a title is not found, so a renamed slide never drops a fix silently.
module.exports = function applyFixes(seed, fixes) {
  const find = (title) => {
    for (const sec of seed.sections) {
      const i = sec.slides.findIndex((s) => s.title === title);
      if (i >= 0) return { sec, i };
    }
    throw new Error(`apply_fixes: no slide titled "${title}"`);
  };
  for (const [title, slide] of Object.entries(fixes.replace || {})) {
    const { sec, i } = find(title);
    sec.slides[i] = slide;
  }
  for (const [title, slides] of Object.entries(fixes.insertAfter || {})) {
    const { sec, i } = find(title);
    sec.slides.splice(i + 1, 0, ...slides);
  }
  return seed;
};
