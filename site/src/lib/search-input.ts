// Bound both the pasted text and the number of fuzzy dictionary traversals.
export const searchLimit = 160;
export function validSearch(text: string) {
  return text.length <= searchLimit && text.trim().split(/[\s\p{P}]+/u).length <= 16;
}
