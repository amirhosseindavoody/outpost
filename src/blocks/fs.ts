// Binary-safe file access through the daemon: stat and sniff a file
// (fs_stat), and the pages the viewers show (hex rows, table rows, a whole
// image). The heavy work happens on the host that owns the file, so only the
// visible page crosses an SSH connection.

import type { Host } from "../host";
import type { Resource, ResourceKind } from "./openers";
import { decodeBase64 } from "../terminalOsc";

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

export async function fsStat(host: Host, path: string): Promise<FileStat> {
  return JSON.parse(await host.fsStat(path)) as FileStat;
}

export async function fsHex(host: Host, path: string, offset: number, len: number): Promise<HexPage> {
  return JSON.parse(await host.fsHex(path, offset, len)) as HexPage;
}

export async function fsTable(host: Host, path: string, offset: number, rows: number, delimiter: string): Promise<TablePage> {
  return JSON.parse(await host.fsTable(path, offset, rows, delimiter)) as TablePage;
}

export async function fsImage(host: Host, path: string, mime: string): Promise<ImageView> {
  return JSON.parse(await host.fsImage(path, mime)) as ImageView;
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

export type ArchiveEntry = { path: string; kind: "file" | "directory" | "other"; size: number };

export async function fsArchiveList(host: Host, path: string): Promise<{ entries: ArchiveEntry[]; truncated: boolean }> {
  return JSON.parse(await host.fsArchiveList(path)) as { entries: ArchiveEntry[]; truncated: boolean };
}

/** Up to 1 MiB of an archive member from `offset`, as bytes. */
export async function fsArchiveRead(host: Host, path: string, member: string, offset: number, len: number): Promise<{ bytes: Uint8Array; size: number; eof: boolean }> {
  const page = JSON.parse(await host.fsArchiveRead(path, member, offset, len)) as { data: string; size: number; eof: boolean };
  return { bytes: page.data ? decodeBase64(page.data) ?? new Uint8Array() : new Uint8Array(), size: page.size, eof: page.eof };
}

export async function fsArchiveExtract(host: Host, path: string, member: string, dest: string): Promise<void> {
  await host.fsArchiveExtract(path, member, dest);
}

/** The entries directly inside `folder` ("" is the archive's root), folders first. */
export function archiveChildren(entries: readonly ArchiveEntry[], folder: string): Array<{ name: string; kind: "file" | "directory" | "other" }> {
  const prefix = folder ? `${folder}/` : "";
  return entries
    .filter((entry) => entry.path.startsWith(prefix) && entry.path.length > prefix.length && !entry.path.slice(prefix.length).includes("/"))
    .map((entry) => ({ name: entry.path.slice(prefix.length), kind: entry.kind }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
}
