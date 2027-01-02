// Hosts in resources (protocol 42): a window shows its own workspace and can
// open other targets beside it, each in an explorer block of its own. A
// resource names its host, `file://<host>/<path>`, where the window's own
// host is the empty string (`file:///src/main.rs`), so a block can hold a
// file of either target and a drag between two explorers knows which way a
// copy goes.
import type { Host } from "../host";
import { decodeBase64 } from "../terminalOsc";

/** A file on a host: `host` is a target (`devbox:/srv/app`), "" for the window's own. */
export type HostResource = { host: string; path: string };

/** `file://<host>/<path>`. The host is URI-encoded, since a target has `:` and `/`. */
export function resourceUri(resource: HostResource): string {
  return `file://${encodeURIComponent(resource.host)}/${resource.path}`;
}

/** The host and path of a `file://` URI, or null for anything else. */
export function parseResourceUri(uri: string): HostResource | null {
  if (!uri.startsWith("file://")) return null;
  const rest = uri.slice("file://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return null;
  try {
    return { host: decodeURIComponent(rest.slice(0, slash)), path: rest.slice(slash + 1) };
  } catch {
    return null;
  }
}

/** The last part of a path. */
export function baseName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Where a dropped entry lands: `name` inside `folder` ("" is the root). */
export function dropTarget(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

/** The folder a drop on `path` means: the folder itself, or a file's folder. */
export function dropFolder(path: string, isFolder: boolean): string {
  if (isFolder) return path;
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** A local file path from a file manager drop's `file:` URL. */
export function localPathFromUri(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  let path = decodeURIComponent(uri.slice("file://".length));
  // file:///C:/Users/... on Windows.
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  return path;
}

type Native = {
  peerOpen?: (target: string) => Promise<string>;
  peerClose?: (target: string) => Promise<void>;
  peerList?: (target: string, path: string) => Promise<string>;
  peerStat?: (target: string, path: string) => Promise<string>;
  peerReadRange?: (target: string, path: string, offset: number, len: number) => Promise<string>;
  peerCopy?: (from: string, fromPath: string, to: string, toPath: string) => Promise<string>;
  copyLocalFile?: (localPath: string, to: string, toPath: string) => Promise<string>;
};

function native(window: Host): Native {
  return window as unknown as Native;
}

function need<K extends keyof Native>(window: Host, name: K): NonNullable<Native[K]> {
  const fn = native(window)[name];
  if (typeof fn !== "function") throw new Error("This build of outpost cannot open other hosts");
  return fn as NonNullable<Native[K]>;
}

export type PeerEntry = { name: string; kind: "file" | "directory" | "other" };

export async function openPeer(window: Host, target: string): Promise<{ target: string; root: string; host: string | null }> {
  return JSON.parse(await need(window, "peerOpen")(target));
}

export async function closePeer(window: Host, target: string): Promise<void> {
  const fn = native(window).peerClose;
  if (typeof fn === "function") await fn(target);
}

export async function listOn(window: Host, host: string, path: string): Promise<PeerEntry[]> {
  return JSON.parse(await need(window, "peerList")(host, path || "."));
}

export async function statOn(window: Host, host: string, path: string): Promise<{ kind: string; size: number; content: string }> {
  return JSON.parse(await need(window, "peerStat")(host, path));
}

/** Up to 1 MiB of a text file on `host`. */
export async function readTextOn(window: Host, host: string, path: string): Promise<{ text: string; truncated: boolean }> {
  const page = JSON.parse(await need(window, "peerReadRange")(host, path, 0, 1024 * 1024)) as { data: string; eof: boolean };
  const bytes = page.data ? decodeBase64(page.data) ?? new Uint8Array() : new Uint8Array();
  return { text: new TextDecoder().decode(bytes), truncated: !page.eof };
}

export async function copyBetween(window: Host, from: HostResource, to: HostResource): Promise<{ files: number; bytes: number }> {
  return JSON.parse(await need(window, "peerCopy")(from.host, from.path, to.host, to.path));
}

export async function copyLocal(window: Host, localPath: string, to: HostResource): Promise<{ files: number; bytes: number }> {
  return JSON.parse(await need(window, "copyLocalFile")(localPath, to.host, to.path));
}
