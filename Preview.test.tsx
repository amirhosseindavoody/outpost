import { expect, test, type App } from "nsh/test";
import { open } from "./src/testing/open";
import { modules } from "./src/testing/appModules";
import { linksToPicture, markdownImageSize } from "./src/MarkdownPreview";
import { draggedWidth, savedPageWidth } from "./src/markdown/pageWidth";
import { fitLarge } from "./src/markdown/PictureOverlay";

const page = [
  "# Tides", "", "A line of text.", "",
  "![curve](curve.png)", "",
  "[![linked](curve.png)](https://example.com/harbour)", "",
  "[![small](curve.png)](large.png)",
].join("\n");

/** The app with README.md's preview open, and what it saved. */
async function preview(appearance: Record<string, unknown> = {}, content = page) {
  const stubs = modules();
  const saved = { json: JSON.stringify({ appearance }) };
  const payload = () => JSON.stringify({ path: "/home/dev/.config/outpost/client.json", json: saved.json });
  const text = (path: string) => JSON.stringify({ path, text: content, revision: 0, dirty: false, conflict: false, exists: true });
  const app = await open("./App.tsx", {
    width: 1300,
    height: 800,
    modules: {
      "outpost-native": {
        ...stubs["outpost-native"],
        "WindowHost.clientConfig": payload,
        "WindowHost.clientConfigUpdate": (json: string) => { saved.json = json; return payload(); },
        "WorkspaceHost.bufferOpen": text,
        "WorkspaceHost.bufferRefresh": text,
        "WorkspaceHost.fsStat": (path: string) => JSON.stringify(path.endsWith(".png")
          ? { path, kind: "file", size: 900, modified_ms: 1, content: "image", mime: "image/png" }
          : { path, kind: "file", size: 200, content: "text" }),
        "WorkspaceHost.fsImage": (_: string, mime: string) => JSON.stringify({ uri: "data:image/png;base64,iVBORw0KGgo=", width: 200, height: 100, mime }),
      },
    },
  });
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("id:file-view");
  await app.keyboard.press("mod+shift+m");
  await app.waitUntil(() => app.count("id:markdown-image-shown") === content.split("curve.png").length - 1);
  return { app, appearance: () => (JSON.parse(saved.json) as { appearance?: Record<string, unknown> }).appearance ?? {} };
}

const box = (app: App, id: string) => app.layout("id:" + id)!;
const middle = ({ x, width }: { x: number; width: number }) => x + width / 2;
const near = (value: number, wanted: number, by = 2) => expect(Math.abs(value - wanted) <= by).toBe(true);

test("the edges of a preview drag its width, which stays in the middle and is kept", async () => {
  const { app, appearance } = await preview();
  const pane = box(app, "block-preview-README-md");
  const text = () => box(app, "markdown-preview");
  const full = text().width;
  near(full, pane.width - 48);

  // The edge follows the mouse, and the other one moves as far.
  await app.drag("id:page-edge-right", { x: -150 });
  near(text().width, full - 300);
  near(middle(text()), middle(pane));
  await app.waitUntil(() => appearance().previewWidth !== undefined);
  near(appearance().previewWidth as number, full - 300);

  await app.drag("id:page-edge-left", { x: -50 });
  near(text().width, full - 200);

  // Near the pane's edge the text fills the pane again, whatever its size.
  await app.drag("id:page-edge-left", { x: -95 });
  near(text().width, full);
  await app.waitUntil(() => appearance().previewWidth === undefined);

  // So does a double click.
  await app.drag("id:page-edge-right", { x: -150 });
  near(text().width, full - 300);
  await app.drag("id:page-edge-right", { x: 0 });
  near(text().width, full - 300);
  await app.drag("id:page-edge-right", { x: 0 });
  await app.waitUntil(() => appearance().previewWidth === undefined);
  near(text().width, full);
});

test("a preview opens at the width that was kept", async () => {
  const { app } = await preview({ previewWidth: 420 });
  near(box(app, "markdown-preview").width, 420);
  near(middle(box(app, "markdown-preview")), middle(box(app, "block-preview-README-md")));
  // The page keeps it while it is edited.
  await app.press("id:preview-edit");
  await app.waitFor("id:markdown-live-README-md");
  near(box(app, "markdown-live-README-md").width, 420);
  expect(savedPageWidth(undefined)).toBe(null);
  expect(savedPageWidth(20)).toBe(null);
  expect(savedPageWidth("wide")).toBe(null);
  expect(draggedWidth(600, -400, 900)).toBe(240);
  expect(draggedWidth(600, 200, 900)).toBe(null);
});

test("a preview's pictures are in the middle and open large", async () => {
  const { app, appearance } = await preview({}, "# Tides\n\n![curve](curve.png)");
  near(middle(box(app, "markdown-image-open")), middle(box(app, "markdown-preview")));
  expect(box(app, "markdown-image-open").width).toBe(200);

  await app.press("id:markdown-image-open");
  await app.waitFor("id:picture-overlay");
  expect(app.texts()).toContain("curve");
  // Larger than on the page, and the zoom keys are the picture's while it is open.
  await app.waitUntil(() => app.texts().includes("200%"));
  expect(box(app, "picture-shown").width).toBe(400);
  await app.keyboard.press("mod+=");
  await app.waitUntil(() => app.texts().includes("300%"));
  await app.keyboard.press("mod+-");
  await app.keyboard.press("mod+-");
  await app.waitUntil(() => app.texts().includes("150%"));
  await app.keyboard.press("mod+0");
  await app.waitUntil(() => app.texts().includes("200%"));
  expect(appearance().contentZoom).toBe(undefined);

  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:picture-overlay"));
  await app.press("id:markdown-image-open");
  await app.waitFor("id:picture-overlay");
  await app.press("id:picture-close");
  await app.waitUntil(() => !app.shows("id:picture-overlay"));

  // With the overlay gone the keys are the page's again, and its pictures grow too.
  await app.keyboard.press("mod+=");
  await app.waitUntil(() => appearance().contentZoom === 110);
  await app.waitUntil(() => box(app, "markdown-image-open").width === 220);
});

test("a press on a picture in a link follows the link, unless it leads to a picture", async () => {
  const { app } = await preview();
  // Of the three, the one that leads to a web page does not open large.
  expect(app.count("id:markdown-image-open")).toBe(2);
  expect(linksToPicture("https://example.com/a/harbour.PNG?raw=true")).toBe(true);
  expect(linksToPicture("../images/curve.svg")).toBe(true);
  expect(linksToPicture("https://example.com/png")).toBe(false);
  expect(markdownImageSize({}, { width: 200, height: 100 }, 1.5)).toEqual({ width: 300, aspectRatio: 2 });
  // Large, but no larger than its pixels bear.
  expect(fitLarge({ width: 100, height: 50 }, { width: 1000, height: 800 }, 2).scale).toBe(2);
  expect(fitLarge({ width: 1920, height: 400 }, { width: 1000, height: 800 }, 2).scale).toBe(0.5);
});
