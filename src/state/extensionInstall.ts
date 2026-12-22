// Installing extensions from a Git URL and changing their settings
// (protocol 50). The daemon clones into its user extensions folder, so an
// installed extension runs on the daemon's host in every workspace where it
// is on; the Settings view asks before it installs.
import { WorkspaceHost } from "outpost-native";
import { parseExtensionList, parseExtensionSettings, type ExtensionEntry, type ExtensionSettingsState } from "../extensions";

type Native = {
  installExtension?: (url: string, gitRef: string, update: boolean) => Promise<string>;
  uninstallExtension?: (id: string) => Promise<string>;
  extensionSettings?: (id: string) => Promise<string>;
  setExtensionSettings?: (id: string, values: string) => Promise<string>;
};

function native(): Native {
  return WorkspaceHost as unknown as Native;
}

export function extensionInstallAvailable(): boolean {
  return typeof native().installExtension === "function";
}

export async function installExtension(url: string, gitRef: string, update: boolean): Promise<ExtensionEntry[]> {
  const fn = native().installExtension;
  if (typeof fn !== "function") throw new Error("This outpost cannot install extensions");
  return parseExtensionList(await fn(url.trim(), gitRef.trim(), update));
}

export async function uninstallExtension(id: string): Promise<ExtensionEntry[]> {
  const fn = native().uninstallExtension;
  if (typeof fn !== "function") throw new Error("This outpost cannot remove extensions");
  return parseExtensionList(await fn(id));
}

export async function extensionSettings(id: string): Promise<ExtensionSettingsState | null> {
  const fn = native().extensionSettings;
  if (typeof fn !== "function") return null;
  return parseExtensionSettings(await fn(id));
}

/** Saves settings; a secret's `null` clears it, and a secret left blank is left as it was. */
export async function saveExtensionSettings(id: string, values: Record<string, string | boolean | null>): Promise<ExtensionSettingsState | null> {
  const fn = native().setExtensionSettings;
  if (typeof fn !== "function") throw new Error("This outpost cannot save extension settings");
  return parseExtensionSettings(await fn(id, JSON.stringify(values)));
}

/** The values to send for a settings form: changed fields only, blank secrets left out. */
export function settingsChanges(
  kinds: Record<string, "text" | "switch" | "secret">,
  saved: Record<string, string | boolean>,
  form: Record<string, string | boolean>,
  cleared: readonly string[],
): Record<string, string | boolean | null> {
  const changes: Record<string, string | boolean | null> = {};
  for (const [key, kind] of Object.entries(kinds)) {
    if (cleared.includes(key)) {
      changes[key] = null;
      continue;
    }
    const value = form[key];
    if (value === undefined) continue;
    if (kind === "secret") {
      if (typeof value === "string" && value !== "") changes[key] = value;
      continue;
    }
    if (value !== saved[key]) changes[key] = value;
  }
  return changes;
}
