export type TextMatch = { row: number; column: number; length: number };

export function findTextLines(lines: Iterable<string>, query: string): TextMatch[] {
  if (!query) return [];
  const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const matches: TextMatch[] = [];
  let row = 0;
  for (const line of lines) {
    expression.lastIndex = 0;
    for (const match of line.matchAll(expression)) matches.push({ row, column: match.index, length: match[0].length });
    row++;
  }
  return matches;
}
