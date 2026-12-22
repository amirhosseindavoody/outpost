import { expect, test } from "nsh/test";
import { baseName, dropFolder, dropTarget, localPathFromUri, parseResourceUri, resourceUri } from "./hosts";

test("a resource URI carries its host, empty for the window's own", () => {
  expect(resourceUri({ host: "", path: "src/main.rs" })).toBe("file:///src/main.rs");
  const uri = resourceUri({ host: "devbox:/srv/app", path: "data/a b.csv" });
  expect(uri).toBe("file://devbox%3A%2Fsrv%2Fapp/data/a b.csv");
  expect(parseResourceUri(uri)).toEqual({ host: "devbox:/srv/app", path: "data/a b.csv" });
  expect(parseResourceUri("file:///README.md")).toEqual({ host: "", path: "README.md" });
  expect(parseResourceUri("zip:///a.zip")).toBe(null);
});

test("a drop lands in the folder under the mouse, keeping the name", () => {
  expect(dropFolder("data/cities.csv", false)).toBe("data");
  expect(dropFolder("top.txt", false)).toBe("");
  expect(dropFolder("data", true)).toBe("data");
  expect(dropTarget("data", baseName("logs/today.log"))).toBe("data/today.log");
  expect(dropTarget("", baseName("photos/"))).toBe("photos");
});

test("file manager drops become local paths on Linux and Windows", () => {
  expect(localPathFromUri("file:///home/me/My%20Notes.txt")).toBe("/home/me/My Notes.txt");
  expect(localPathFromUri("file:///C:/Users/me/a.txt")).toBe("C:/Users/me/a.txt");
  expect(localPathFromUri("/plain/path")).toBe("/plain/path");
});
