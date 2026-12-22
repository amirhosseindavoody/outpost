// Binary-safe file access through the daemon: stat and sniff a file
// (fs_stat), and the pages the viewers show (hex rows, table rows, a whole
// image). The heavy work happens on the host that owns the file, so only the
// visible page crosses an SSH connection.

import { WorkspaceHost } from "outpost-native";
import type { Resource, ResourceKind } from "./openers";

export type FsKind = "file" | "directory" | "broken_link" | "other";
export type ContentKind = "empty" | "text" | "image" | "archive" | "binary";

export type FileStat = {
  path: string;
  kind: FsKind;
  size: number;
  modified_ms?: number;
  symlink_target?: string;
  content: ContentKind;
  mime?: string;
  encoding?: string;
  escapes?: boolean;
};

export type HexLine = { offset: number; hex: string; ascii: string };
export type HexPage = { offset: number; size: number; eof: boolean; lines: HexLine[] };
export type TablePage = { offset: number; next: number; size: number; eof: boolean; rows: string[][] };
export type ImageView = { uri: string; width?: number | null; height?: number | null; mime: string };

export async function fsStat(path: string): Promise<FileStat> {
  return JSON.parse(await WorkspaceHost.fsStat(path)) as FileStat;
}

export async function fsHex(path: string, offset: number, len: number): Promise<HexPage> {
  return JSON.parse(await WorkspaceHost.fsHex(path, offset, len)) as HexPage;
}

export async function fsTable(path: string, offset: number, rows: number, delimiter: string): Promise<TablePage> {
  return JSON.parse(await WorkspaceHost.fsTable(path, offset, rows, delimiter)) as TablePage;
}

export async function fsImage(path: string, mime: string): Promise<ImageView> {
  return JSON.parse(await WorkspaceHost.fsImage(path, mime)) as ImageView;
}

/** What the registry needs from a stat. An empty file is text: it opens in
 * the editor. */
export function resourceFromStat(path: string, stat: FileStat): Resource {
  const kind: ResourceKind = stat.content === "empty" ? "text" : stat.content;
  return stat.escapes ? { path, size: stat.size, kind, escapes: true } : { path, size: stat.size, kind };
}

/** A size as people read it: 512 B, 7.5 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
