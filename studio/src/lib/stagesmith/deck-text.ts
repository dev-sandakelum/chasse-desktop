export function checkEntryPath(p: string): boolean {
  if (!p || p.length > 200 || /^[A-Za-z]:/.test(p)) return false;
  if (p.includes("\\") || p.includes("\0") || p.startsWith("/")) return false;
  const parts = p.split("/");
  return !parts.some((s) => s === "" || s === "." || s === "..");
}

/** parse `// @file <path>` sections from AI text */
export function parseDeckTsx(text: string): { files: Record<string, string>; warnings: string[] } {
  const warnings: string[] = [];
  const files: Record<string, string> = Object.create(null);
  const buckets = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^\/\/\s*@file\s+(.+)$/);
    if (m) {
      current = m[1].trim().replace(/^\.?\//, "");
      if (!checkEntryPath(current)) {
        warnings.push(`Skipped illegal path "${current}"`);
        current = null;
      } else if (!buckets.has(current)) {
        buckets.set(current, []);
      }
    } else if (current !== null) {
      buckets.get(current)!.push(line);
    } else if (line.trim()) {
      if (!warnings.some((w) => w.includes("before the first")))
        warnings.push("Text before the first // @file marker was ignored");
    }
  }
  for (const [p, ls] of buckets) files[p] = ls.join("\n");
  return { files, warnings };
}
