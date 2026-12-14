import { expect, test } from "nsh/test";
import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  readResizeSize,
  readStoredSize,
} from "./panelSize";
import { extractWorkspaceState, updateWorkspaceStateDoc } from "./session";

test("clamps sidebar and terminal sizes", () => {
  expect(readStoredSize(100, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT)).toBe(SIDEBAR_MIN);
  expect(readStoredSize(900, TERMINAL_MIN, TERMINAL_MAX, TERMINAL_DEFAULT)).toBe(TERMINAL_MAX);
  expect(readStoredSize(SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT)).toBeUndefined();
  expect(readStoredSize("300", SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT)).toBeUndefined();
  expect(readResizeSize(180)).toBe(180);
  expect(readResizeSize({ size: 200 })).toBe(200);
  expect(readResizeSize(null)).toBeNull();
});

test("round-trips panel sizes in workspace state", () => {
  const key = "local:/tmp";
  const base = updateWorkspaceStateDoc("{}", key, {
    tabs: [],
    activeFile: null,
    folder: "",
    sidebarWidth: 300,
    terminalHeight: 180,
    graphHeight: 300,
    graphCollapsed: true,
  });
  const saved = extractWorkspaceState(base, key);
  expect(saved?.sidebarWidth).toBe(300);
  expect(saved?.terminalHeight).toBe(180);
  expect(saved?.graphHeight).toBe(300);
  expect(saved?.graphCollapsed).toBe(true);
  const cleared = updateWorkspaceStateDoc(base, key, {
    tabs: [],
    activeFile: null,
    folder: "",
  });
  const next = extractWorkspaceState(cleared, key);
  expect(next?.sidebarWidth).toBeUndefined();
  expect(next?.terminalHeight).toBeUndefined();
  expect(next?.graphHeight).toBeUndefined();
  expect(next?.graphCollapsed).toBeUndefined();
});
