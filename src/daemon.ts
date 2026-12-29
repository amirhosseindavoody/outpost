// Requests that need nothing from the native module but the way to the
// daemon. A new one is a variant of `Request` in crates/outpost-protocol and a
// row here.

import { WorkspaceHost } from "outpost-native";
import type { WorkspaceEditBufferUpdate } from "./FileEditor";
import type { Selection } from "./lsp/projectServers";

type Requests = {
  format_text: {
    asks: { path: string; text: string; choice: { kind: "project" | "any" } | { kind: "named"; name: string } };
    answers: { formatter: string | null; text: string };
  };
  /** `result.skipped` says in words what was not run. */
  lsp_save_actions: {
    asks: { path: string; language: string; kinds: string[] };
    answers: { result: { skipped: string[] }; buffers: WorkspaceEditBufferUpdate[] };
  };
  lsp_select: { asks: { answer: boolean | null }; answers: { selection: Selection } };
};

export async function ask<K extends keyof Requests>(type: K, fields: Requests[K]["asks"]): Promise<Requests[K]["answers"]> {
  return JSON.parse(await WorkspaceHost.ask(JSON.stringify({ type, ...fields })));
}
