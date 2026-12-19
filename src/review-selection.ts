export type ReviewRange = { start: number; end: number };

export function sourceSelection(source: string, selection: ReviewRange): ReviewRange {
  // The textarea collapses each CRLF into one UTF-16 unit.
  let { start, end } = selection;
  for (const { index } of source.matchAll(/\r\n/g)) {
    if (index >= end) break;
    if (index < start) start++;
    end++;
  }
  return { start, end };
}
