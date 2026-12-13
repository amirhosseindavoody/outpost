import { signal } from "nsh";

export type NavLocation = {
  path: string;
  line: number;
  column: number;
};

type NavStack = {
  (): NavLocation[];
  set(next: NavLocation[]): void;
};

function sameLocation(a: NavLocation, b: NavLocation): boolean {
  return a.path === b.path && a.line === b.line && a.column === b.column;
}

function pushBounded(
  target: NavStack,
  entry: NavLocation,
  limit: number,
): void {
  const list = target();
  const top = list[list.length - 1];
  if (top && sameLocation(top, entry)) return;
  const next = list.length >= limit ? [...list.slice(-(limit - 1)), entry] : [...list, entry];
  target.set(next);
}

/** Tracks per-workspace editor navigation history for Back and Forward jumps. */
export function createNavigationHistory(maxEntries = 100) {
  const back: NavStack = signal<NavLocation[]>([]);
  const forward: NavStack = signal<NavLocation[]>([]);

  function canGoBack(): boolean {
    return back().length > 0;
  }

  function canGoForward(): boolean {
    return forward().length > 0;
  }

  function push(from: NavLocation | null, to: NavLocation): void {
    if (!from || sameLocation(from, to)) return;
    pushBounded(back, from, maxEntries);
    forward.set([]);
  }

  function step(
    source: NavStack,
    destination: NavStack,
    current: NavLocation | null,
  ): NavLocation | null {
    const list = source();
    if (!list.length) return null;
    const target = list[list.length - 1]!;
    source.set(list.slice(0, -1));
    if (current && !sameLocation(current, target)) {
      pushBounded(destination, current, maxEntries);
    }
    return target;
  }

  function stepBack(current: NavLocation | null): NavLocation | null {
    return step(back, forward, current);
  }

  function stepForward(current: NavLocation | null): NavLocation | null {
    return step(forward, back, current);
  }

  function clear(): void {
    back.set([]);
    forward.set([]);
  }

  return { back, forward, canGoBack, canGoForward, push, stepBack, stepForward, clear };
}
