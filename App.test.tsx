import { expect, open, test } from "nsh/test";

const root = [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }];

function modules() {
  return {
    "outpost-native": {
      "WorkspaceHost.open": () => JSON.stringify({ root: "/home/dev/project", host: "dev@lab", entries: root }),
      "WorkspaceHost.list": (path: string) => JSON.stringify(path === "src" ? [
        { name: "main.rs", kind: "file" },
        { name: "binary", kind: "file" },
      ] : root),
      "WorkspaceHost.read": (path: string) => {
        if (path === "src/main.rs") return "fn main() {}";
        if (path === "README.md") return "# Outpost";
        throw new Error("binary files cannot be viewed");
      },
    },
  };
}

test("browses folders and opens a daemon file", async () => {
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  expect(app.texts()).toContain("dev@lab");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-main.rs");
  await app.press("id:entry-main.rs");
  await app.waitFor("id:file-view");
  expect(app.texts()).toContain("src/main.rs");
  expect(app.texts()).toContain("Read only");
  expect(app.value("id:file-view")).toBe("fn main() {}");
  await app.press("id:parent-folder");
  await app.waitFor("id:entry-README.md");
  await app.press("id:entry-README.md");
  await app.waitFor("text:README.md");
  expect(app.value("id:file-view")).toBe("# Outpost");
});

test("keeps the previous file open if another file cannot be read", async () => {
  const app = await open("./App.tsx", { width: 1050, height: 700, modules: modules() });
  await app.waitFor("id:entry-src");
  await app.press("id:entry-src");
  await app.waitFor("id:entry-main.rs");
  await app.press("id:entry-main.rs");
  await app.waitFor("id:file-view");
  await app.press("id:entry-binary");
  await app.waitFor("id:workspace-error");
  expect(app.texts()).toContain("binary files cannot be viewed");
  expect(app.value("id:file-view")).toBe("fn main() {}");
});
