import { expect, test } from "nsh/test";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "../session";
import {
  isWorkspaceTourPath,
  parseCodeTour,
  sanitizeActiveTour,
  tourDescriptionIsSimpleMarkdown,
} from "./files";

test("parses a CodeTour and skips invalid steps", () => {
  const tour = parseCodeTour(JSON.stringify({
    title: " Intro ",
    description: "Walk the editor",
    steps: [
      { file: "src/main.rs", line: 12, title: "Start", description: "Open main" },
      { description: "No file for this step" },
      { file: "../secret", description: "Stay inside the workspace" },
      { file: "/etc/passwd", title: "Absolute" },
      { file: "src/lib.rs", line: 0 },
      { file: "src/lib.rs", line: 1.5 },
      { line: "4" },
      {},
      "step",
      { title: "Notes", description: "Use `npm test`" },
    ],
  }), ".tours/intro.json");
  expect(tour).toEqual({
    id: ".tours/intro.json",
    title: "Intro",
    description: "Walk the editor",
    steps: [
      { file: "src/main.rs", line: 12, title: "Start", description: "Open main" },
      { description: "No file for this step" },
      { description: "Stay inside the workspace" },
      { title: "Absolute" },
      { title: "Notes", description: "Use `npm test`" },
    ],
  });
  expect(isWorkspaceTourPath(".tours/intro.json")).toBe(true);
  expect(isWorkspaceTourPath(".outpost/tours/next.json")).toBe(true);
  expect(isWorkspaceTourPath(".tours/nested/no.json")).toBe(false);
  expect(isWorkspaceTourPath("src/main.rs")).toBe(false);
});

test("drops tours that are missing required fields", () => {
  expect(parseCodeTour("{", ".tours/bad.json")).toBeNull();
  expect(parseCodeTour("[]", ".tours/bad.json")).toBeNull();
  expect(parseCodeTour(JSON.stringify({ description: "No title", steps: [{ title: "A" }] }), ".tours/bad.json")).toBeNull();
  expect(parseCodeTour(JSON.stringify({ title: "Empty", steps: [] }), ".tours/bad.json")).toBeNull();
  expect(parseCodeTour(JSON.stringify({ title: "   ", steps: [{ title: "A" }] }), ".tours/bad.json")).toBeNull();
  expect(parseCodeTour(JSON.stringify({ title: "No steps" }), ".tours/bad.json")).toBeNull();
  expect(parseCodeTour(JSON.stringify({ title: "Only junk", steps: [{}, null, { line: -2 }] }), ".outpost/tours/x.json")).toBeNull();
  expect(sanitizeActiveTour({ id: ".tours/intro.json", step: 1 })).toEqual({ id: ".tours/intro.json", step: 1 });
  expect(sanitizeActiveTour({ id: "", step: 0 })).toBeUndefined();
  expect(sanitizeActiveTour({ id: ".tours/intro.json", step: -1 })).toBeUndefined();
  expect(sanitizeActiveTour(null)).toBeUndefined();
  expect(tourDescriptionIsSimpleMarkdown("Open main")).toBe(false);
  expect(tourDescriptionIsSimpleMarkdown("Use `npm test`")).toBe(true);
  expect(tourDescriptionIsSimpleMarkdown("<b>bold</b>")).toBe(false);
});

test("keeps the active tour in client state", () => {
  const doc = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
    sidebar: "tours",
    tour: { id: ".tours/intro.json", step: 2 },
  });
  const restored = extractWorkspaceState(doc, "local:/repo");
  expect(restored?.sidebar).toBe("tours");
  expect(restored?.tour).toEqual({ id: ".tours/intro.json", step: 2 });
  const cleared = updateWorkspaceStateDoc(doc, "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
  });
  expect(extractWorkspaceState(cleared, "local:/repo")?.tour).toBeUndefined();
  const invalid = updateWorkspaceStateDoc("{}", "local:/repo", {
    tabs: [],
    activeFile: null,
    folder: "",
    tour: { id: "", step: 3 },
  });
  expect(extractWorkspaceState(invalid, "local:/repo")?.tour).toBeUndefined();
});
