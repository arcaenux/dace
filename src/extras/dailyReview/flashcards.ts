export interface Flashcard { question: string; answer: string; hash: string }

/** Parse plain Markdown lines without changing the saved note text. */
export function extractFlashcards(markdown: string): Flashcard[] {
  return markdown.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(.+?)\s*==\s*(.+?)\s*$/.exec(line);
    if (!match) return [];
    const question = match[1].trim();
    const answer = match[2].trim();
    if (!question || !answer) return [];
    let hash = 2166136261;
    for (let index = 0; index < question.length; index += 1) hash = Math.imul(hash ^ question.charCodeAt(index), 16777619);
    return [{ question, answer, hash: (hash >>> 0).toString(16).padStart(8, "0") }];
  });
}
