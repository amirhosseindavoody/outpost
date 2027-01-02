/** Which workspaces to unload so that at most `limit` stay: those away longest, and never the one on screen. */
export function leastRecent<Item extends { number: number; lastShown: number }>(loaded: readonly Item[], shown: number, limit: number): Item[] {
  return loaded
    .filter((item) => item.number !== shown)
    .sort((one, other) => one.lastShown - other.lastShown)
    .slice(0, Math.max(0, loaded.length - limit));
}
