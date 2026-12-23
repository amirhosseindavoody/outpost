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
// An extension's block is
// `block:ext:<extension>/<block>`, or `...@<path>` when an opener opened it
// on a file.

import type { IconName } from "../Icon";

export const BLOCK_PREFIX = "block:";

export type BlockKind = "settings" | "history" | "replace" | "diff" | "agent" | "files" | "terminal" | "activity" | "ext" | "ports" | "pkg";

export const BLOCK_KINDS: readonly BlockKind[] = ["settings", "history", "replace", "diff", "agent", "files", "terminal", "activity", "ext", "ports", "pkg"];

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

/** The dock key of an extension block: `<extension>/<block>[@<path>]`. */
export function extensionBlockKey(extension: string, block: string, path?: string): string {
  return path === undefined ? `${extension}/${block}` : `${extension}/${block}@${path}`;
}

/** The parts of an extension block's key, or null. */
export function parseExtensionBlockKey(key: string): { extension: string; block: string; path?: string } | null {
  const at = key.indexOf("@");
  const head = at < 0 ? key : key.slice(0, at);
  const slash = head.indexOf("/");
  if (slash <= 0 || slash === head.length - 1) return null;
  const parts: { extension: string; block: string; path?: string } = { extension: head.slice(0, slash), block: head.slice(slash + 1) };
  if (at >= 0) parts.path = key.slice(at + 1);
  return parts;
}
