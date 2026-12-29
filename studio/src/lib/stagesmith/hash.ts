/** FNV-1a (32-bit) string hash, base-36, length-suffixed — cheap cache keys
 *  for strings that may be megabytes long (theme CSS, data URLs, compiled
 *  modules). Not cryptographic; collisions only cost a wrong cache hit. */
export function hashString(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + "." + s.length.toString(36);
}
