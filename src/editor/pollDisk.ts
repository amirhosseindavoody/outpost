import { cleanup, effect, untracked } from "nsh";
import { isAbsolutePath } from "../absolutePath";

/**
 * Looks at the file on screen again and again. The daemon reports the changes
 * in the workspace itself while it watches the folders; the slow check is for
 * file systems that report none, such as NFS. Nobody watches a file outside
 * the workspace.
 */
export function pollDisk(given: { check: () => Promise<void>; selected: () => string | null; watched: () => boolean; onError: (failure: unknown) => void }) {
  let timer: number | undefined;
  let round = 0;
  const poll = () => {
    const mine = ++round;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await given.check(); }
      catch (failure) { if (mine === round) given.onError(failure); }
      if (mine === round) poll();
    }, given.watched() && !isAbsolutePath(given.selected() ?? "") ? 15_000 : 1200);
  };
  effect(() => {
    given.selected();
    untracked(poll);
  });
  cleanup(() => {
    round++;
    clearTimeout(timer);
  });
}
