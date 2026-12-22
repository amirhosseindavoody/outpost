import { expect, test } from "nsh/test";
import { settingsChanges } from "./extensionInstall";

test("a settings form sends only what changed, and never a blank secret", () => {
  const kinds = { greeting: "text", loud: "switch", token: "secret", other: "secret" } as const;
  expect(settingsChanges(kinds, { greeting: "hi", loud: false }, { greeting: "hi", loud: true, token: "", other: "abc" }, []))
    .toEqual({ loud: true, other: "abc" });
  expect(settingsChanges(kinds, {}, { token: "x" }, ["token"])).toEqual({ token: null });
});
