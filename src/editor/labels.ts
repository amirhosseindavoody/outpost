import { isViewerPath, viewerTarget } from "../blocks/openers";
import { isVirtualBufferPath } from "../clientCommands";

export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "latin1";
export type LineEnding = "lf" | "crlf" | "cr";

export function encodingLabel(encoding: string, bom: boolean): string {
  if (encoding === "utf-16le") return "UTF-16 LE";
  if (encoding === "utf-16be") return "UTF-16 BE";
  if (encoding === "latin1") return "Latin-1";
  return bom ? "UTF-8 BOM" : "UTF-8";
}

export function eolLabel(eol: string): string {
  if (eol === "crlf") return "CRLF";
  if (eol === "cr") return "CR";
  return "LF";
}

export function isUntitledPath(path: string | null | undefined): boolean {
  return Boolean(path && /^untitled:[A-Za-z0-9_-]{1,64}$/.test(path));
}

export function bufferLabel(path: string): string {
  const numeric = /^untitled:(\d+)$/.exec(path);
  if (numeric) return `Untitled-${numeric[1]}`;
  if (isUntitledPath(path)) return `Untitled (${path.slice("untitled:".length)})`;
  return path;
}

export function tabLabel(path: string): string {
  if (isVirtualBufferPath(path)) return path;
  if (isViewerPath(path)) return tabLabel(viewerTarget(path));
  return isUntitledPath(path) ? bufferLabel(path) : path.split("/").pop() ?? path;
}

export function pathBreadcrumbSegments(path: string): Array<{ label: string; folderPath: string | null }> {
  if (isUntitledPath(path) || isVirtualBufferPath(path)) {
    return [{ label: isVirtualBufferPath(path) ? path : bufferLabel(path), folderPath: null }];
  }
  const parts = path.split("/").filter(Boolean);
  // Outside the workspace the folders are named from the root on.
  const root = path.startsWith("/") ? "/" : "";
  return parts.map((label, index) => ({
    label: index === 0 && parts.length > 1 ? root + label : label,
    folderPath: index < parts.length - 1 ? root + parts.slice(0, index + 1).join("/") : null,
  }));
}
