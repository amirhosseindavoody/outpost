// Blocks: every surface in the centre dock is an instance of a block kind.
// A file tab is the editor block (or a viewer, see openers.ts); settings, a
// diff, Git history, the replace preview and an agent session are blocks
// too, so they open as tabs beside files, split and move like them. So is
// an explorer (`files`): the sidebar has one, and more can open in the dock.
//
// An instance's dock id is `block:<kind>` for a kind that has one instance
// (settings, history) and `block:<kind>:<key>` for one with many (a diff per
// file). Blocks have no daemon buffer behind them. A package block is
// `block:pkg:<its daemon id>`, such as `block:pkg:dev.example.notes/board:1`.

import type { IconName } from "../Icon";

export const BLOCK_PREFIX = "block:";

export type BlockKind = "settings" | "history" | "replace" | "diff" | "changes" | "agent" | "files" | "terminal" | "activity" | "ports" | "preview" | "pkg";

export const BLOCK_KINDS: readonly BlockKind[] = ["settings", "history", "replace", "diff", "changes", "agent", "files", "terminal", "activity", "ports", "preview", "pkg"];

export type BlockInfo = {
  title: string;
  icon?: IconName;
  /** A tooltip or detail line, such as a diff's path. */
  detail?: string;
};

export function isBlockPath(path: string): boolean {
  return path.startsWith(BLOCK_PREFIX);
}

/** The dock id of a block instance. */
export function blockId(kind: BlockKind, key?: string): string {
  return key === undefined ? `${BLOCK_PREFIX}${kind}` : `${BLOCK_PREFIX}${kind}:${key}`;
}

/** The kind and key of a block id, or null for any other dock id. */
export function parseBlockId(id: string): { kind: BlockKind; key: string | null } | null {
  if (!isBlockPath(id)) return null;
  const rest = id.slice(BLOCK_PREFIX.length);
  const colon = rest.indexOf(":");
  const kind = (colon < 0 ? rest : rest.slice(0, colon)) as BlockKind;
  if (!BLOCK_KINDS.includes(kind)) return null;
  return { kind, key: colon < 0 ? null : rest.slice(colon + 1) };
}

/** Kinds whose instances are the same thing as a test id (`block-settings`). */
export function blockTestId(id: string): string {
  return id.replace(/[^a-z0-9-]+/gi, "-").replace(/-+$/, "");
}
