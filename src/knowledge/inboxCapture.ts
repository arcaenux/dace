export function appendInboxContent(previous: string, line: string): string {
  const cleanLine = line.trim();
  if (!cleanLine) return previous;
  const existing = previous.replace(/\s+$/, "");
  return existing ? `${existing}\n${cleanLine}` : cleanLine;
}
