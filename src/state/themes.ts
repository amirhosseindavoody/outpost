// The themes to pick from: the built-in ones, the user's files and the ones
// packages add. The choice is a name in client.json, read when the window starts.
import type { Signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import type { Command } from "../CommandPalette";
import { packageThemes, type PackageEntry } from "../packages";
import { tryParseJsonObject } from "../settings";
import { lightColors } from "../theme";
import { listThemes, readThemeSources } from "../themes";

type Config = { path: string | null; json: string };

export function createThemes(options: {
  packages: () => readonly PackageEntry[];
  clientConfig: Signal<Config>;
  onChosen: () => void;
}) {
  async function select(name: string) {
    const document = tryParseJsonObject((JSON.parse(await WorkspaceHost.clientConfig()) as Config).json);
    document.theme = name;
    options.clientConfig.set(JSON.parse(await WorkspaceHost.clientConfigUpdate(JSON.stringify(document))));
    options.onChosen();
  }

  function commands(): Command[] {
    let files: ReturnType<typeof readThemeSources> = [];
    try {
      files = readThemeSources(WorkspaceHost.themeFiles());
    } catch {
      // No themes folder: the built-in ones are left.
    }
    // A package's theme is saved with the user's own when it is picked, so it
    // stays when the window opens another host. The package's copy is the newer.
    const added = packageThemes(options.packages());
    files = [...files.filter((file) => !added.some((theme) => theme.file === file.file)), ...added];
    return listThemes(files, lightColors).map((entry) => ({
      id: `theme-${entry.key.replace(/[^A-Za-z0-9._-]+/g, "-")}`,
      label: entry.name,
      detail: entry.error ?? (entry.file ?? "Built-in"),
      icon: "sparkles" as const,
      disabled: entry.error !== null,
      run: async () => {
        const theme = added.find((theme) => theme.file === entry.file);
        if (theme) WorkspaceHost.saveThemeFile(theme.file, theme.text);
        await select(entry.name);
      },
    }));
  }

  /** The name in client.json; empty for the default. */
  const current = () => String(tryParseJsonObject(options.clientConfig().json).theme ?? "");

  return { commands, current };
}
