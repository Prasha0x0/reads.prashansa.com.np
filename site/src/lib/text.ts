// Python str.isspace() also includes the four ASCII information separators.
const pythonSpace = String.raw`[\p{White_Space}\u001c-\u001f]`;
const edges = new RegExp(`^${pythonSpace}+|${pythonSpace}+$`, "gu");
const article = new RegExp(`^(?:the|an|a)${pythonSpace}+`, "u");
const series = new RegExp(`${pythonSpace}*\\([^()]*#[^()]*\\)$`, "u");

function words(value: string): string {
  return value.match(/[\p{L}\p{N}\p{M}]+/gu)?.join(" ") ?? "";
}

export function normTitle(value: string | null | undefined): string {
  const title = (value ?? "").normalize("NFKC").toLowerCase().replace(edges, "");
  return words(title.replace(series, "").replace(article, ""));
}

export function normAuthor(value: string | null | undefined): string {
  const author = (value ?? "").normalize("NFKC").toLowerCase();
  const parts = author.split(",");
  return words(parts.length === 2 ? `${parts[1]} ${parts[0]}` : author);
}
