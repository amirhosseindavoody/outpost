// What the editor sends to the workspace: the edits, never the whole text.
import { expect, test } from "nsh/test";
import { open } from "./src/testing/open";
import { modules, root } from "./src/testing/appModules";

type Edit = { range: { start: { line: number; column: number }; end: { line: number; column: number } }; text: string };

/** A workspace with one file that keeps count of what it is sent. */
function workspace(text: string) {
  const state = { text, disk: text, revision: 0, sent: [] as string[], whole: 0, saves: 0, refuse: false, wrong: false };
  const buffer = (withText: boolean) => JSON.stringify({
    path: "README.md", text: withText ? state.text : "", revision: state.revision, dirty: state.text !== state.disk, conflict: false, exists: true,
    encoding: "utf-8", bom: false, eol: "lf", read_only: false, lossy: false,
  });
  const base = modules()["outpost-native"] as Record<string, unknown>;
  const stubs = {
    "outpost-native": {
      ...base,
      "WorkspaceHost.open": () => JSON.stringify({ target: "local", root: "/home/dev/project", entries: root }),
      "WorkspaceHost.bufferOpen": () => buffer(true),
      "WorkspaceHost.bufferRefresh": () => buffer(true),
      "WorkspaceHost.bufferEdit": (_path: string, _revision: number, next: string) => {
        state.whole++;
        state.text = next;
        state.revision++;
        return buffer(true);
      },
      "BufferEdits.send": (_path: string, revision: number, changes: string, length: number) => {
        expect(revision).toBe(state.revision);
        if (state.refuse) return "";
        state.sent.push(changes);
        let next = state.text;
        for (const change of JSON.parse(changes) as Edit[][]) {
          const offset = (at: { line: number; column: number }, lines = next.split("\n")) =>
            lines.slice(0, at.line).reduce((sum, line) => sum + line.length + 1, 0) + at.column;
          // The last in the text first, so that the ones before it stay in place.
          for (const { range, text: put } of change) next = next.slice(0, offset(range.start)) + put + next.slice(offset(range.end));
        }
        expect(next.length).toBe(length);
        state.text = state.wrong ? next.replace("a", "b") : next;
        state.revision++;
        return buffer(false);
      },
      "BufferEdits.matches": (_path: string, revision: number, shown: string) => revision === state.revision && shown === state.text,
      "WorkspaceHost.bufferSave": () => {
        state.saves++;
        state.disk = state.text;
        return buffer(true);
      },
    },
  };
  return { state, stubs };
}

async function start(text: string) {
  const { state, stubs } = workspace(text);
  const app = await open("./App.tsx", { platform: "linux", width: 1100, height: 720, modules: stubs });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  const save = async () => {
    const before = state.saves;
    await app.keyboard.press("mod+s");
    await app.waitUntil(() => state.saves > before, { timeout: 8000 });
  };
  /** Presses the keys of `text`; what no key has is pasted at the carets. */
  const type = async (text: string) => {
    for (const part of text.match(/[a-z ]|[^a-z ]+/g) ?? []) {
      if (/^[a-z ]$/.test(part)) await app.keyboard.press(part === " " ? "space" : part);
      else await app.paste("id:file-view", { text: part });
    }
  };
  // The caret goes to the start with the keyboard in the editor.
  await app.type("id:file-view", "");
  await app.keyboard.press("mod+home");
  return { app, state, save, type };
}

test("typing, pasting, undo and several carets go as edits, and the saved text is the one on screen", async () => {
  const { app, state, save, type } = await start("alpha\nbeta 😀 é\nalpha\n\tend\n");
  await type("one ");
  await app.waitUntil(() => state.text.startsWith("one alpha"));
  // Only what was typed, in one message or, when the keys come slowly, in a few.
  const typed = state.sent.flatMap((changes) => JSON.parse(changes) as Edit[][]).flat().map((change) => change.text);
  expect(typed.join("")).toBe("one ");
  await app.keyboard.press("down");
  await app.keyboard.press("end");
  await type("日本 👩‍💻!");
  await app.keyboard.press("enter");
  await app.waitUntil(() => state.text.includes("é日本 👩‍💻!\n"));
  await app.keyboard.press("backspace");
  await app.keyboard.press("backspace");
  await app.keyboard.press("mod+z");
  await app.keyboard.press("mod+z");
  await app.keyboard.press("mod+shift+z");
  // Two carets: the word "alpha" in the first and in a later line.
  await app.keyboard.press("mod+home");
  await app.keyboard.press("mod+right");
  await app.keyboard.press("mod+right");
  await app.keyboard.press("mod+d");
  await app.keyboard.press("mod+d");
  await type("two");
  await save();
  expect(state.whole).toBe(0);
  expect(state.disk).toBe(app.value("id:file-view"));
  expect(state.disk.split("two").length).toBe(3);
});

test("the whole text goes when the edits can't be used", async () => {
  const { app, state, save, type } = await start("alpha\n");
  state.refuse = true;
  await type("x");
  await app.waitUntil(() => state.whole === 1);
  expect(state.text).toBe("xalpha\n");
  state.refuse = false;
  await type("y");
  await save();
  expect(state.whole).toBe(1);
  expect(state.disk).toBe("xyalpha\n");
});

test("a save never writes another text than the one on screen", async () => {
  const { app, state, save, type } = await start("alpha\n");
  state.wrong = true;
  await type("x");
  await app.waitUntil(() => state.text === "xblpha\n");
  await save();
  expect(state.disk).toBe("xalpha\n");
  expect(state.whole).toBe(1);
});
