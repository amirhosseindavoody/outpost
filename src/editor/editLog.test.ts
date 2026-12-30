import { expect, test } from "nsh/test";
import { createEditLog } from "./editLog";

const at = (line: number, column: number, text: string) => ({ range: { start: { line, column }, end: { line, column } }, text });

test("changes that follow each other are sent together, once", () => {
  const log = createEditLog();
  log.record("a", "x", "xy", [at(0, 1, "y")]);
  log.record("a", "xy", "xyz", [at(0, 2, "z")]);
  expect(log.take("a", "x", "xyz")).toBe(JSON.stringify([[at(0, 1, "y")], [at(0, 2, "z")]]));
  expect(log.take("a", "x", "xyz")).toBe(null);
  expect(log.check("a")).toBe(true);
  expect(log.check("a")).toBe(false);
});

test("typing on while the last changes are sent starts from the text that was sent", () => {
  const log = createEditLog();
  log.record("a", "x", "xy", [at(0, 1, "y")]);
  expect(log.take("a", "x", "xy")).toBeTruthy();
  log.record("a", "xy", "xyz", [at(0, 2, "z")]);
  expect(log.take("a", "xy", "xyz")).toBeTruthy();
});

test("a text that changed in another way is not sent as edits", () => {
  const log = createEditLog();
  // The file was read again in between.
  log.record("a", "x", "xy", [at(0, 1, "y")]);
  expect(log.take("a", "disk", "xy")).toBe(null);
  // The save policy changed the text after the last edit.
  log.record("a", "x", "x ", [at(0, 1, " ")]);
  expect(log.take("a", "x", "x")).toBe(null);
  // A change without edits, such as a formatter's.
  log.record("a", "x", "xy", [at(0, 1, "y")]);
  log.record("a", "xy", "q", undefined);
  log.record("a", "q", "qr", [at(0, 1, "r")]);
  expect(log.take("a", "x", "qr")).toBe(null);
  // An edit that starts from another text begins anew.
  log.record("a", "x", "xy", [at(0, 1, "y")]);
  log.record("a", "disk", "disks", [at(0, 4, "s")]);
  expect(log.take("a", "disk", "disks")).toBe(JSON.stringify([[at(0, 4, "s")]]));
  expect(log.check("a")).toBe(true);
});

test("a change of very many places goes as one span", () => {
  const log = createEditLog();
  log.record("a", "x", "y", Array.from({ length: 2001 }, () => at(0, 0, "")));
  expect(log.take("a", "x", "y")).toBe(null);
});
