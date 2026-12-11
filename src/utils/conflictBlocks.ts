export interface ConflictBlock {
  ours: string;
  base: string | null;
  theirs: string;
  result: string | null;
}

type ConflictSection = string | ConflictBlock;

function marker(line: string, char: string, width: number): boolean {
  const end = line.slice(width);
  return line.startsWith(char.repeat(width)) && (end.startsWith(" ") || /^\r?\n?$/.test(end));
}

export function parseConflict(text: string): ConflictSection[] {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const sections: ConflictSection[] = [];
  let plainStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const opening = lines[i].match(/^<{7,}(?= |\r?\n?$)/);
    if (!opening) continue;
    const width = opening[0].length;
    let base = -1;
    let separator = -1;
    let closing = i + 1;
    for (; closing < lines.length; closing++) {
      const line = lines[closing];
      if (separator < 0 && marker(line, "|", width)) base = closing;
      else if (separator < 0 && marker(line, "=", width)) separator = closing;
      else if (marker(line, ">", width)) break;
    }
    if (closing === lines.length) break;
    if (separator < 0) {
      i = closing;
      continue;
    }
    if (i > plainStart) sections.push(lines.slice(plainStart, i).join(""));
    sections.push({
      ours: lines.slice(i + 1, base < 0 ? separator : base).join(""),
      base: base < 0 ? null : lines.slice(base + 1, separator).join(""),
      theirs: lines.slice(separator + 1, closing).join(""),
      result: null,
    });
    plainStart = closing + 1;
    i = closing;
  }

  if (plainStart < lines.length) sections.push(lines.slice(plainStart).join(""));
  return sections;
}

export function resolvedConflict(sections: ConflictSection[]): string | null {
  const result: string[] = [];
  for (const section of sections) {
    if (typeof section === "string") result.push(section);
    else if (section.result === null) return null;
    else result.push(section.result);
  }
  return result.join("");
}
