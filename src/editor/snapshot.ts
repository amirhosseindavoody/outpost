// A shared buffer as the daemon answers with it.
import type { LineEnding, TextEncoding } from "./labels";

export type Snapshot = {
  path: string;
  text: string;
  revision: number;
  dirty: boolean;
  conflict: boolean;
  exists: boolean;
  encoding: TextEncoding;
  bom: boolean;
  eol: LineEnding;
  readOnly: boolean;
  lossy: boolean;
};

export function parseSnapshot(raw: string): Snapshot {
  const value: unknown = JSON.parse(raw);
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const encoding = record.encoding;
  const eol = record.eol;
  return {
    path: typeof record.path === "string" ? record.path : "",
    text: typeof record.text === "string" ? record.text : "",
    revision: typeof record.revision === "number" ? record.revision : 0,
    dirty: record.dirty === true,
    conflict: record.conflict === true,
    exists: record.exists === true,
    encoding: encoding === "utf-16le" || encoding === "utf-16be" || encoding === "latin1" ? encoding : "utf-8",
    bom: record.bom === true,
    eol: eol === "crlf" || eol === "cr" ? eol : "lf",
    readOnly: record.read_only === true,
    lossy: record.lossy === true,
  };
}
