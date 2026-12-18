/** Text layout for the terminal. */

const MAX_DESCRIPTION = 300;

/** Shortens long text at a word boundary. */
export function summarise(text: string, limit = MAX_DESCRIPTION): string {
  // Some sites leave code-style escapes in their text: \n for a new line, \' for a quote.
  const flat = text.replace(/\\[nrt]/g, ' ').replace(/\\(['"])/g, '$1').replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : limit)}...`;
}

/** Lays a long list out side by side. */
export function columns(items: string[], perRow = 3): string {
  const width = Math.max(...items.map((item) => item.length)) + 3;
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(items.slice(i, i + perRow).map((item) => item.padEnd(width)).join('').trimEnd());
  }
  return rows.join('\n');
}
