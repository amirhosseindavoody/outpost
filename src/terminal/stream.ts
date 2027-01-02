// The terminal stream: the daemon pushes what a terminal writes.
import type { Host } from "../host";

/** How long one wait for output lasts. */
export const streamWaitMs = 15000;

export function hasPtyStream(host: Host): boolean {
  return typeof host.ptyStreamNext === "function"
    && typeof host.ptyStreamSend === "function"
    && typeof host.ptyStreamClose === "function";
}
