import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";

type Asked = { type: string; path?: string; op?: string; page?: number; sheet?: number; first?: number; typeset?: boolean };

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A workspace whose files are `names`, and a daemon that reads documents. */
function host(names: string[], asked: Asked[], typeset: () => object = () => ({})) {
  const base = modules()["outpost-native"] as Record<string, unknown>;
  const ask = base["WorkspaceHost.ask"] as (request: string) => string;
  const entries = names.map((name) => ({ name, kind: "file" }));
  const answers: Record<string, (wanted: Asked) => object> = {
    pages: () => ({ pages: [[61200, 79200], [61200, 79200], [61200, 79200]] }),
    page: () => ({ data: PNG }),
    word: () => ({ markdown: "# Minutes\n\nAll agreed.\n", left_out: ["comments"] }),
    sheet: (wanted) => ({ sheets: ["Costs", "Notes"], rows: wanted.sheet ? [["see costs"]] : [["item", "price"], ["bolt", "0.3"]], height: wanted.sheet ? 1 : 450, width: wanted.sheet ? 1 : 2 }),
    typeset: () => ({ ok: true, program: "latexmk", messages: [], ...typeset() }),
  };
  return {
    "outpost-native": {
      ...base,
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries }),
      "WorkspaceHost.list": () => JSON.stringify(entries),
      "WorkspaceHost.fsStat": (path: string) => JSON.stringify({ path, kind: "file", size: 5000, content: path.endsWith(".pdf") ? "binary" : /\.(tex|md)$/.test(path) ? "text" : "archive", mtime_ms: 0 }),
      "WorkspaceHost.bufferOpen": (path: string) => JSON.stringify({ path, text: "\\documentclass{article}\n\\foo\n", revision: 1, dirty: false }),
      "WorkspaceHost.ask": (request: string) => {
        const wanted = JSON.parse(request) as Asked;
        if (wanted.type !== "document") return ask(request);
        asked.push(wanted);
        return JSON.stringify({ type: "document", ...answers[wanted.op!]!(wanted) });
      },
    },
  };
}

test("a PDF shows its pages in a pane that zooms, and draws only those in view", async () => {
  const asked: Asked[] = [];
  const app = await open("App.tsx", { platform: "linux", width: 1200, height: 760, modules: host(["paper.pdf"], asked) });
  await app.waitFor("id:entry-paper.pdf");
  await app.press("id:entry-paper.pdf");
  await app.waitFor("id:pdf-page-1");
  expect(app.texts()).toContain("Page 1 of 3");
  await app.waitUntil(() => asked.filter((wanted) => wanted.op === "page").length === 2);
  expect(app.shows("id:pdf-page-3")).toBe(false);
  await app.press("id:pdf-viewer-bar-forward");
  await app.press("id:pdf-viewer-bar-forward");
  await app.waitFor("id:pdf-page-3");
  await app.waitUntil(() => app.texts().includes("Page 3 of 3"));
  await app.press("id:pdf-viewer-zoom-in");
  expect(app.shows("id:pdf-viewer-pane")).toBe(true);
});

test("a spreadsheet pages through its rows and changes sheets, and a Word document reads as text", async () => {
  const asked: Asked[] = [];
  const app = await open("App.tsx", { platform: "linux", width: 1200, height: 760, modules: host(["costs.xlsx", "minutes.docx"], asked) });
  await app.waitFor("id:entry-costs.xlsx");
  await app.press("id:entry-costs.xlsx");
  await app.waitFor("id:sheet-row-2");
  expect(app.texts()).toContain("Rows 1 to 2 of 450");
  expect(app.texts("id:sheet-header")).toEqual(["#AB"]);
  await app.press("id:sheet-viewer-bar-forward");
  await app.waitFor("id:sheet-row-201");
  await app.press("id:sheet-tab-1");
  await app.waitUntil(() => app.texts().includes("see costs"));
  expect(asked.at(-1)).toMatchObject({ op: "sheet", sheet: 1, first: 0 });
  await app.press("id:entry-minutes.docx");
  await app.waitFor("id:word-viewer-left-out");
  expect(app.texts()).toContain("Not shown: comments");
});

test("a LaTeX file is typeset when its preview opens, and again when it is saved", async () => {
  const asked: Asked[] = [];
  let failing = false;
  const app = await open("App.tsx", {
    platform: "linux", width: 1200, height: 760,
    modules: host(["note.tex"], asked, () => failing ? { ok: true, messages: [{ error: true, text: "Undefined control sequence.", line: 2 }] } : {}),
  });
  await app.waitFor("id:entry-note.tex");
  await app.press("id:entry-note.tex");
  await app.waitFor("id:file-view");
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:pdf-page-1");
  expect(asked.filter((wanted) => wanted.op === "typeset").length).toBe(1);
  expect(asked.find((wanted) => wanted.op === "pages")).toMatchObject({ path: "note.tex", typeset: true });
  failing = true;
  await app.press("id:latex-run");
  await app.waitFor("id:latex-messages");
  expect(app.texts()).toContain("2: Undefined control sequence.");
});

test("a Markdown preview is edited as it looks", async () => {
  const app = await open("./App.tsx", { platform: "linux", width: 1200, height: 760, modules: host(["notes.md"], []) });
  await app.waitFor("id:entry-notes.md");
  await app.press("id:entry-notes.md");
  await app.waitFor("id:markdown-open-preview");
  await app.press("id:markdown-open-preview");
  await app.waitFor("id:markdown-preview");
  await app.press("id:preview-edit");
  await app.waitFor("id:markdown-live-notes-md");
  await app.type("id:markdown-live-notes-md", "# Plan\n\nWith **care**.");
  // The change is in the file: its tab beside the preview is marked unsaved, and its headings are the ones listed.
  await app.waitUntil(() => app.shows("id:editor-tab-dirty-notes.md") && app.shows("id:markdown-heading-1"));
  await app.press("id:preview-edit");
  await app.waitFor("id:markdown-preview");
  expect(app.shows("id:markdown-live-notes-md")).toBe(false);
});
