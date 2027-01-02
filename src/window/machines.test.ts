import { expect, test } from "nsh/test";
import { folderRows, machineRows, restarted, shortPath, splitPath, startFolder, type Listing } from "./folderRows";
import { extractMachines, extractRecentFolders, groupByMachine, isHostName, rememberFolderDoc, splitTarget, updateMachinesDoc } from "./machines";

test("a target names its machine and its path", () => {
  const split = (target: string) => Object.values(splitTarget(target));
  expect(split("/srv/app")).toEqual(["", "/srv/app"]);
  expect(split("dev@build:/srv/app")).toEqual(["dev@build", "/srv/app"]);
  expect(split("lab:~/a:b")).toEqual(["lab", "~/a:b"]);
  expect(split("dev@[::1]:/srv")).toEqual(["dev@[::1]", "/srv"]);
  expect(split("wsl:Ubuntu:~")).toEqual(["wsl:Ubuntu", "~"]);
  expect(split("container:abc:/work")).toEqual(["container:abc", "/work"]);
  expect(split("C:/work")).toEqual(["", "C:/work"]);
  expect(split("C:\\work")).toEqual(["", "C:\\work"]);
});

test("a machine's name is one that SSH takes", () => {
  for (const name of ["lab", "dev@build-box", "10.0.0.2", "dev@[::1]", "me@host.example.com"]) expect([name, isHostName(name)]).toEqual([name, true]);
  for (const name of ["", "-oProxyCommand=x", "a b", "lab:/srv", "/srv", "a@b@c", "me@-x"]) expect([name, isHostName(name)]).toEqual([name, false]);
});

test("workspaces are listed under their machines, this computer first", () => {
  const item = (target: string) => ({ name: target, target });
  const saved = ["lab:/a", "/b", "build:/c", "lab:/d"].map(item);
  expect(groupByMachine(["empty", "lab"], saved).map(({ machine, items }) => [machine, items.map((one) => one.target)])).toEqual([
    ["", ["/b"]], ["empty", []], ["lab", ["lab:/a", "lab:/d"]], ["build", ["build:/c"]],
  ]);
});

test("the state keeps machines and the folders that were opened last", () => {
  const json = updateMachinesDoc('{"workspaceRail":[]}', ["lab", "build"]);
  expect(extractMachines(json)).toEqual(["lab", "build"]);
  expect(JSON.parse(updateMachinesDoc(json, []))).toEqual({ workspaceRail: [] });
  let recent = json;
  for (const target of ["lab:/a", "/b", "lab:/a/"]) recent = rememberFolderDoc(recent, target);
  expect(extractRecentFolders(recent)).toEqual(["lab:/a/", "/b"]);
  expect(extractMachines(recent)).toEqual(["lab", "build"]);
  expect(extractRecentFolders("nonsense")).toEqual([]);
});

const listing: Listing = {
  path: "/home/dev", parent: "/home", home: "/home/dev",
  folders: [{ name: ".cache" }, { name: "boats", repository: true }, { name: "Notes" }, { name: "sailboat" }],
};
const rows = (text: string, more = {}) => folderRows({ machine: "lab", text, listing, fresh: text === "~/", recent: ["lab:/srv/boats", "/local", "lab:/srv/open"], open: ["lab:/srv/open"], ...more })
  .map((row) => `${row.kind} ${"target" in row ? row.target : "path" in row ? row.path : ""}`);

test("recent folders come first, then the folder itself, the one above and those in it", () => {
  expect(rows("~/")).toEqual(["recent lab:/srv/boats", "open lab:/home/dev", "up /home", "folder /home/dev/boats", "folder /home/dev/Notes", "folder /home/dev/sailboat"]);
  // Deeper, or while the folder is not known yet.
  expect(rows("/home/dev/")[0]).toBe("open lab:/home/dev");
  expect(rows("~/", { listing: null })).toEqual(["recent lab:/srv/boats"]);
});

test("a typed name narrows the list, and a dot shows hidden folders", () => {
  expect(rows("~/boat")).toEqual(["recent lab:/srv/boats", "folder /home/dev/boats", "folder /home/dev/sailboat"]);
  expect(rows("~/NO")).toEqual(["folder /home/dev/Notes"]);
  expect(rows("~/.")).toEqual(["folder /home/dev/.cache"]);
  const files = { listing: { ...listing, files: [".profile", "boat.md", "todo.txt"] } };
  expect(rows("~/boat", files).slice(1)).toEqual(["folder /home/dev/boats", "file /home/dev/boat.md", "folder /home/dev/sailboat"]);
  expect(rows("~/.", files)).toEqual(["folder /home/dev/.cache", "file /home/dev/.profile"]);
  expect(rows("build:/srv/x")).toEqual(["target build:/srv/x"]);
});

test("a path is split where its last folder ends", () => {
  expect(splitPath("~/src/ou")).toEqual({ folder: "~/src/", name: "ou" });
  expect(splitPath("src")).toEqual({ folder: "~/", name: "src" });
  expect(splitPath("~")).toEqual({ folder: "~/", name: "" });
  expect(splitPath("C:\\work\\bo")).toEqual({ folder: "C:/work/", name: "bo" });
  expect(shortPath("/home/dev/src", "/home/dev")).toBe("~/src");
  expect(shortPath("/home/developer", "/home/dev")).toBe("/home/developer");
});

test("a path that is typed after another one takes its place", () => {
  const after = (text: string) => restarted(`~/${text}`);
  expect(["/srv", "~", "~/src", "C:/work", "lab:/srv", "src/a", "src"].map(after)).toEqual(["/srv", "~", "~/src", "C:/work", "lab:/srv", "~/src/a", "~/src"]);
  expect(restarted("//server/share")).toBe("//server/share");
});

test("the picker starts beside the folder that is open, or the last one of its machine", () => {
  const start = (machine: string) => startFolder(machine, "/home/dev/src/app", ["lab:/srv/site/", "lab:/a/b", "pier:~"]);
  expect(["", "lab", "pier", "new"].map(start)).toEqual(["/home/dev/src/", "/srv/", "~/", "~/"]);
});

test("machines to choose from are the window's, those of the SSH settings, and what was typed", () => {
  const list = (text: string) => machineRows({ text, machines: ["", "lab"], known: ["lab", "pier"] })
    .map((row) => (row.kind === "machine" ? `${row.machine || "here"}${row.added ? "" : " known"}` : row.kind === "connect" ? `connect ${row.machine}` : row.kind));
  expect(list("")).toEqual(["here", "lab", "pier known"]);
  expect(list("pi")).toEqual(["pier known", "connect pi"]);
  expect(list("pier")).toEqual(["pier known"]);
  // A name that is typed in full comes first.
  expect(machineRows({ text: "linux", machines: ["", "wsl:my-linux"], known: ["linux"] }).map((row) => row.kind === "machine" && row.machine)).toEqual(["linux", "wsl:my-linux"]);
  expect(list("dev@new")).toEqual(["connect dev@new"]);
  expect(list("dev@new:/srv")).toEqual(["target"]);
  expect(list("~/src")).toEqual(["target"]);
  expect(list("wsl:Ubuntu")).toEqual(["connect wsl:Ubuntu"]);
});
