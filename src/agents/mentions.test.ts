import { expect, test } from "nsh/test";
import { complete, matchingCommands, mentionOf, quoted, shownAttachments, tokenAt } from "./mentions";

test("the caret finds the mention or command it is in", () => {
  expect(tokenAt("/", 1)).toEqual({ sign: "/", query: "", start: 0 });
  expect(tokenAt("/rev", 4)).toEqual({ sign: "/", query: "rev", start: 0 });
  expect(tokenAt("/review this", 12)).toBe(null);
  expect(tokenAt("see /review", 11)).toBe(null);
  expect(tokenAt("look at @src/a", 14)).toEqual({ sign: "@", query: "src/a", start: 8 });
  expect(tokenAt("look at @src/a now", 14)?.query).toBe("src/a");
  expect(tokenAt("mail me@home", 12)).toBe(null);
});

test("a chosen suggestion takes the token's place", () => {
  const text = "look at @src now";
  const token = tokenAt(text, 12);
  if (!token) throw new Error("no token");
  expect(complete(text, token, 12, "@src/main.ts")).toEqual({ text: "look at @src/main.ts now", caret: 21 });
  expect(complete("/re", { sign: "/", query: "re", start: 0 }, 3, "/review")).toEqual({ text: "/review ", caret: 8 });
  expect(mentionOf("my file.ts")).toBe('@"my file.ts"');
});

test("a mentioned file has no chip until its mention is deleted", () => {
  const file = { kind: "file", name: "a.ts", path: "src/a.ts" } as const;
  const changes = { kind: "changes", name: "Changes" } as const;
  expect(shownAttachments("see @src/a.ts", [file, changes])).toEqual([changes]);
  expect(shownAttachments("see", [file, changes])).toEqual([file, changes]);
});

test("commands match from their start first, and quotes keep the draft", () => {
  const commands = [{ name: "preview" }, { name: "review" }, { name: "plan" }];
  expect(matchingCommands(commands, "RE").map((command) => command.name)).toEqual(["review", "preview"]);
  expect(quoted("one\n\ntwo\n", "")).toBe("> one\n>\n> two\n\n");
  expect(quoted("one", "Hi ")).toBe("Hi\n\n> one\n\n");
});
