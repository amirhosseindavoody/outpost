// The workspace flows as Windows runs them: headless, as `platform: "windows"`, with
// stand-ins for the daemon. The Windows UI workflow runs them on a Windows machine,
// where the native module is its Windows build; windows-host.test.tsx covers the real
// desktop host, which takes no stand-ins.
import { expect, open, test } from "nsh/test";

const SHOTS = "target/ui-screenshots";

type TestApp = Awaited<ReturnType<typeof open>>;

/** A screenshot on a real host; headless runs draw nothing, so they skip it. */
async function shot(app: TestApp, name: string) {
  try {
    await app.screenshot(`${SHOTS}/${name}.png`);
  } catch (error) {
    if (!String(error).includes("needs a real platform")) throw error;
  }
}

/** Opens a tree folder unless the saved state already did. */
async function openFolder(app: TestApp, path: string, child: string) {
  if (!app.shows(`id:entry-${child}`)) await app.press(`id:entry-${path}`);
  await app.waitFor(`id:entry-${child}`);
}

const rootEntries = [
  { name: "docs", kind: "directory" },
  { name: "src", kind: "directory" },
  { name: "README.md", kind: "file" },
];

function natives(extra: Record<string, unknown> = {}) {
  const listing: Record<string, Array<{ name: string; kind: string }>> = {
    ".": rootEntries.slice(),
    docs: [{ name: "flow.md", kind: "file" }],
    src: [{ name: "main.rs", kind: "file" }],
  };
  const texts: Record<string, string> = {
    "README.md": "# Outpost\n",
    "src/main.rs": "fn main() {}\n",
    "docs/flow.md": [
      "# Flow",
      "",
      "```mermaid",
      "flowchart LR",
      "  Gauge[Tide gauge] --> Check{Valid?}",
      "  Check -- yes --> Store[(tides.csv)]",
      "  Check -- no --> Alert[Alert]",
      "```",
      "",
    ].join("\n"),
  };
  const moves: string[] = [];
  const buffer = (path: string) => JSON.stringify({ path, text: texts[path] ?? "", revision: 0, dirty: false, conflict: false, exists: true });
  const modules = {
    "outpost-native": {
      "WorkspaceHost.open": () => JSON.stringify({ root: "C:\\dev\\project", host: "wsl", entries: listing["."] }),
      "WorkspaceHost.list": (path: string) => JSON.stringify(listing[path || "."] ?? []),
      "WorkspaceHost.listMany": (paths: string[]) => JSON.stringify(paths.map((path) => ({ path, entries: listing[path] ?? [] }))),
      "WorkspaceHost.explorerRename": (from: string, to: string) => {
        moves.push(`${from}->${to}`);
        const name = from.split("/").pop()!;
        const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : ".";
        const target = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : ".";
        const entry = listing[parent]!.find((item) => item.name === name)!;
        listing[parent] = listing[parent]!.filter((item) => item !== entry);
        listing[target] = [...(listing[target] ?? []), entry];
      },
      "WorkspaceHost.gitStatus": () => JSON.stringify({ repo: true, branch: "main", entries: [] }),
      "WorkspaceHost.bufferOpen": buffer,
      "WorkspaceHost.bufferRefresh": buffer,
      "WorkspaceHost.bufferDrafts": () => "[]",
      "WorkspaceHost.workspaceTrust": () => JSON.stringify({ choice: "trusted", environment: "none", environment_path: null, applied: true }),
      "WorkspaceHost.ptyList": () => "[]",
      ...extra,
    },
  };
  return { modules, moves };
}

test("Windows: the explorer tree, its menus, and drag and drop", async () => {
  const { modules, moves } = natives();
  const app = await open("../App.tsx", { width: 1200, height: 760, platform: "windows", modules });
  await app.waitFor("id:entry-README.md");
  await openFolder(app, "docs", "docs/flow.md");
  await openFolder(app, "src", "src/main.rs");
  await app.wait(300);
  await shot(app, "windows-01-tree");

  await app.rightClick("id:entry-README.md");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  expect(app.menu()!.map((item) => item.label)).toContain("Copy relative path");
  await app.closeMenu();
  await app.press("id:explorer-view-options");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  expect(app.menu()!.map((item) => item.label)).toContain("Show hidden files");
  await app.closeMenu();

  // Rows: docs, docs/flow.md, src, src/main.rs, README.md. README.md onto src/main.rs lands in src.
  await app.drag("id:entry-README.md", { y: -22 });
  await app.waitUntil(() => moves.length === 1);
  expect(moves).toEqual(["README.md->src/README.md"]);
  await app.waitFor("id:entry-src/README.md");
  await shot(app, "windows-02-after-drop");
});

test("Windows: Mermaid diagrams draw with the native renderer", async () => {
  const { modules } = natives();
  const app = await open("../App.tsx", { width: 1200, height: 760, platform: "windows", modules });
  await app.waitFor("id:entry-docs");
  await openFolder(app, "docs", "docs/flow.md");
  await app.press("id:entry-docs/flow.md");
  await app.waitFor("id:markdown-mode-preview");
  await app.press("id:markdown-mode-preview");
  await app.waitFor("id:mermaid-diagram", { timeout: 20000 });
  await app.wait(500);
  await shot(app, "windows-03-mermaid");
});

test("Windows: the terminal pastes with Ctrl+V and reports right clicks to a TUI", async () => {
  const sent: string[] = [];
  let frame = 0;
  const { modules } = natives({
    "WorkspaceHost.ptySpawn": () => JSON.stringify({ id: "1", command: "bash", agent: null }),
    "WorkspaceHost.ptyResolve": (_id: string, path: string) => path,
    "WorkspaceHost.ptyClose": () => undefined,
    "WorkspaceHost.ptyExchange": (_id: string, offset: number, input: string) => {
      if (input) sent.push(input);
      frame++;
      if (frame === 1) {
        return JSON.stringify({ text: "user@wsl:~/project$ ", offset: 20, dropped: 0, eof: false, cwd: "/home/dev/project" });
      }
      if (frame === 2 || !sent.some((chunk) => chunk.includes("pasted text"))) {
        return JSON.stringify({ text: "", offset, dropped: 0, eof: false, cwd: "/home/dev/project" });
      }
      if (frame < 1000 && !sent.some((chunk) => chunk.includes("\r"))) {
        return JSON.stringify({ text: "", offset, dropped: 0, eof: false, cwd: "/home/dev/project" });
      }
      frame = 1000;
      return JSON.stringify({
        text: "\x1b[?1049h\x1b[?1002h\x1b[?1006hTUI ready",
        offset: offset + 40,
        dropped: 0,
        eof: false,
        cwd: "/home/dev/project",
      });
    },
  });
  const app = await open("../App.tsx", { width: 1200, height: 760, platform: "windows", modules, clipboard: "pasted text" });
  await app.waitFor("id:entry-README.md");
  await app.press("id:new-terminal");
  await app.waitFor("id:terminal-surface-1");
  await app.waitFor("text:user@wsl:~/project$");
  await app.press("id:terminal-surface-1");
  await app.keyboard.press("ctrl+v");
  await app.waitUntil(() => sent.some((chunk) => chunk.includes("pasted text")));
  await shot(app, "windows-04-terminal");

  for (const key of ["t", "u", "i", "enter"]) await app.keyboard.press(key);
  await app.waitFor("id:terminal-mouse-overlay-1");
  await app.rightClick("id:terminal-mouse-overlay-1");
  await app.waitUntil(() => sent.some((chunk) => /\x1b\[<2;\d+;\d+M/.test(chunk)));
  await app.waitUntil(() => sent.some((chunk) => /\x1b\[<2;\d+;\d+m/.test(chunk)));
  // One press and one release: the menu event after the release does not press again.
  expect(sent.filter((chunk) => /\x1b\[<2;\d+;\d+M/.test(chunk)).length).toBe(1);
});
