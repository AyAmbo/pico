export function possibleSecret(text: string) {
  return /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{18,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_\w{24,}|AKIA[A-Z0-9]{16})\b|\b(?:api[-_]?key|password|access[-_]?token|client[-_]?secret)["']?\s*[:=]\s*["']?[^\s"']{8,}|authorization\s*:\s*Bearer\s+\S{8,}/i.test(
    text,
  );
}

export function promptSources(text: string) {
  const pattern =
    /^> \[([^\n]+)\]\n> [^\n]*(?:\n> (?!\[[^\n]+\]\n> )[^\n]*)*|@\[([^\n\]]+)\]\(pico:\/\/session\/[\w-]+\)|(?<!\S)@(?:"[^"\n]+"|[^\s]+)|^> \[Paste\]$/gm;
  return [...text.matchAll(pattern)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    label: m[1] ?? (m[2] ? "Session · " + m[2] : m[0].slice(1)),
    value: m[0],
  }));
}
