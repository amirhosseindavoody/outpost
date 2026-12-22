import { expect, test } from "nsh/test";
import { createFileTree, foldersBetween, within } from "./fileTree";

const listing: Record<string, Array<{ name: string; kind: "file" | "directory" }>> = {
  "": [{ name: "src", kind: "directory" }, { name: "README.md", kind: "file" }],
  src: [{ name: "ui", kind: "directory" }, { name: "main.rs", kind: "file" }],
  "src/ui": [{ name: "button.tsx", kind: "file" }],
};

function tree(root: string) {
  return createFileTree({
    list: async (path) => listing[path] ?? [],
    view: () => ({ patterns: [], showHidden: false, showIgnored: false, foldersFirst: true }),
    hidden: () => false,
    root,
    onError: (failure) => { throw failure; },
  });
}

test("within and foldersBetween", () => {
  expect(within("", "a/b")).toBe(true);
  expect(within("src", "src/ui/x")).toBe(true);
  expect(within("src", "srcs/x")).toBe(false);
  expect(foldersBetween("", "src/ui/button.tsx")).toEqual(["src", "src/ui"]);
  expect(foldersBetween("src", "src/ui/button.tsx")).toEqual(["src/ui"]);
  expect(foldersBetween("src/ui", "README.md")).toEqual([]);
});

test("a tree starts at a folder, moves up and reveals a file outside it", async () => {
  const files = tree("src/ui");
  await files.navigate("src/ui");
  expect(files.rows().map((row) => row.path)).toEqual(["src/ui/button.tsx"]);
  await files.up();
  expect(files.root()).toBe("src");
  expect(files.rows().map((row) => row.path)).toEqual(["src/ui", "src/main.rs"]);
  await files.reveal("README.md");
  expect(files.root()).toBe("");
  expect(files.selected()).toBe("README.md");
  await files.reveal("src/ui/button.tsx");
  expect(files.rows().map((row) => `${row.depth}:${row.path}`)).toEqual(["0:src", "1:src/ui", "2:src/ui/button.tsx", "1:src/main.rs", "0:README.md"]);
});
