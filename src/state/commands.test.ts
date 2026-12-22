import { describe, expect, test } from "nsh/test";
import { ACTION_META } from "../keybindings";
import { buildCommands, COMMAND_SPECS, COMMANDS, commandSpec } from "./commands";

describe("command registry", () => {
  test("every id is unique and every key is a known keybinding", () => {
    const ids = COMMAND_SPECS.map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
    const actions = new Set(ACTION_META.map((item) => item.id as string));
    for (const spec of COMMAND_SPECS) {
      if (spec.key) expect(actions.has(spec.key)).toBe(true);
    }
    expect(commandSpec("settings")?.group).toBe("Preferences");
  });

  test("builds the palette in table order, with slots, shortcuts and overrides", () => {
    const ran: string[] = [];
    const list = buildCommands({
      shortcut: (action) => action === "settings" ? "Ctrl+," : undefined,
      handlers: {
        settings: () => { ran.push("settings"); },
        definition: () => {},
        "change-language-mode": () => {},
      },
      detail: { "change-language-mode": "Open a file first" },
      disabled: { "change-language-mode": true },
      slots: { emacs: [{ id: "emacs-x", label: "Emacs thing", run: () => {} }] },
    });
    expect(list.map((command) => command.id)).toEqual(["settings", "emacs-x", "definition", "change-language-mode"]);
    expect(list[0].shortcut).toBe("Ctrl+,");
    expect(list[2].shortcut).toBe("F12");
    expect(list[3].detail).toBe("Open a file first");
    expect(list[3].disabled).toBe(true);
    void list[0].run();
    expect(ran).toEqual(["settings"]);
    expect(COMMANDS.filter((entry) => "slot" in entry).length).toBe(6);
  });
});
