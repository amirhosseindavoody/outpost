import { expect, test } from "nsh/test";
import { keystrokeId, keystrokeLabel, recordedKeystroke, resolveBindingsForContext } from "./keybindings";

test("a recorded keystroke is written with mod and names the same key", () => {
  const primary = keystrokeId("mod+k") === keystrokeId("cmd+k") ? "cmd" : "ctrl";
  expect(recordedKeystroke(`${primary}+k`)).toBe("mod+k");
  expect(recordedKeystroke(`${primary}+alt+shift+k`)).toBe("mod+alt+shift+k");
  expect(recordedKeystroke("alt+z")).toBe("alt+z");
  expect(recordedKeystroke("f11")).toBe("f11");
  expect(recordedKeystroke("")).toBe("");
  expect(keystrokeLabel("not a key")).toBe("not a key");
});

test("a rule for the same keys replaces a default written another way", () => {
  const primary = keystrokeId("mod+k") === keystrokeId("cmd+k") ? "cmd" : "ctrl";
  const bindings = resolveBindingsForContext([{ key: `${primary}+p`, action: "commands" }], "global");
  const same = bindings.filter((binding) => keystrokeId(binding.key) === keystrokeId("mod+p"));
  expect(same).toEqual([{ key: `${primary}+p`, action: "commands" }]);
  const unbound = resolveBindingsForContext([{ key: "mod+shift+t", action: null, context: "terminal" }], "terminal");
  expect(unbound.some((binding) => keystrokeId(binding.key) === keystrokeId("mod+shift+t"))).toBe(false);
});
