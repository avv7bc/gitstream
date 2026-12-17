/** Only offer navigation for a single, unambiguous commit from the local graph. */
export function referencedCommit(text: string, commits: { oid: string }[]) {
  const tokens = new Set(
    text
      .slice(0, 65536)
      .toLowerCase()
      .match(/\b[a-f0-9]{7,40}\b/g) ?? [],
  );
  for (const token of tokens) {
    const matches = commits.filter((c) => c.oid.startsWith(token));
    if (matches.length === 1) return matches[0].oid;
  }
  return null;
}

export interface MailRepo {
  path: string;
  name: string;
}
export interface CommitLink extends MailRepo {
  oid: string;
}

export function commitLink(
  text: string,
  repos: MailRepo[],
  current: string | null,
  commits: { oid: string }[],
): CommitLink | null {
  const link = text
    .slice(0, 65536)
    .match(/https:\/\/[^\s"<>]+?\/([\w.-]+)\/(?:-\/)?commits?\/([\da-f]{7,40})\b/i);
  if (link) {
    const matches = repos.filter(
      (r) => (r.path.split(/[\\/]/).pop() || "").toLowerCase() === link[1].toLowerCase(),
    );
    if (matches.length === 1) return { ...matches[0], oid: link[2].toLowerCase() };
  }
  if (!current) return null;
  const oid = referencedCommit(text, commits);
  return oid ? { path: current, name: current.split(/[\\/]/).pop() || current, oid } : null;
}
