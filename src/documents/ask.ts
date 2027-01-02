// What the daemon reads out of documents (crates/outpostd/src/documents.rs).
import { ask } from "../daemon";
import type { Host } from "../host";

export type TypesetMessage = { error: boolean; text: string; line?: number };
export type Typeset = { ok: boolean; program: string; messages: TypesetMessage[] };
export type SheetPage = { sheets: string[]; rows: string[][]; height: number; width: number };

/** Each page's size in hundredths of a point. `typeset` means the PDF made of a LaTeX file. */
export const documentPages = async (host: Host, path: string, typeset: boolean): Promise<[number, number][]> =>
  (await ask(host, "document", { path, op: "pages", typeset }) as { pages: [number, number][] }).pages;

export const documentPage = async (host: Host, path: string, page: number, width: number, typeset: boolean): Promise<string> =>
  `data:image/png;base64,${(await ask(host, "document", { path, op: "page", page, width, typeset }) as { data: string }).data}`;

export const typesetDocument = async (host: Host, path: string): Promise<Typeset> =>
  await ask(host, "document", { path, op: "typeset" }) as Typeset;

export const wordDocument = async (host: Host, path: string): Promise<{ markdown: string; left_out: string[] }> =>
  await ask(host, "document", { path, op: "word" }) as { markdown: string; left_out: string[] };

export const sheetPage = async (host: Host, path: string, sheet: number, first: number, count: number): Promise<SheetPage> =>
  await ask(host, "document", { path, op: "sheet", sheet, first, count }) as SheetPage;
