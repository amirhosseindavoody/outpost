// What had the keyboard gets it back when its workspace comes on screen again.
import { effect, untracked } from "nsh";
import type { Host } from "../host";

/** A press on the list of workspaces takes the keyboard a moment before the workspace goes. */
const PRESS_MS = 1000;

export function keepKeyboard(host: Host, focused: () => boolean, focus: () => void) {
  let left = 0;
  let had = false;
  effect(() => {
    if (focused()) return () => { left = Date.now(); };
  });
  effect(() => {
    if (!host.shown()) had = untracked(focused) || Date.now() - left < PRESS_MS;
    else if (had) {
      had = false;
      setTimeout(focus, 0);
    }
  });
}
