// Listing packages, turning them on or off, installing them from a Git URL
// and changing their settings. The daemon clones into its user packages
// folder, so an installed package runs on the daemon's host in every
// workspace where it is on; the Settings view asks before it installs.
import { WorkspaceHost } from "outpost-native";
import { parsePackageList, parsePackageSettings, type PackageEntry, type PackageSettingsState } from "../packages";

type Native = {
  listPackages?: () => Promise<string>;
  setPackageEnabled?: (id: string, enabled: boolean) => Promise<string>;
  installPackage?: (url: string, gitRef: string, update: boolean) => Promise<string>;
  uninstallPackage?: (id: string) => Promise<string>;
  packageSettings?: (id: string) => Promise<string>;
  setPackageSettings?: (id: string, values: string) => Promise<string>;
};

function native(): Native {
  return WorkspaceHost as unknown as Native;
}

/** The packages of this host and the workspace; empty with a daemon that has none. */
export async function listPackages(): Promise<PackageEntry[]> {
  const fn = native().listPackages;
  if (typeof fn !== "function") return [];
  return parsePackageList(await fn());
}

export async function setPackageEnabled(id: string, enabled: boolean): Promise<PackageEntry[]> {
  const fn = native().setPackageEnabled;
  if (typeof fn !== "function") throw new Error("This outpost cannot turn packages on or off");
  return parsePackageList(await fn(id, enabled));
}

export function packageInstallAvailable(): boolean {
  return typeof native().installPackage === "function";
}

export async function installPackage(url: string, gitRef: string, update: boolean): Promise<PackageEntry[]> {
  const fn = native().installPackage;
  if (typeof fn !== "function") throw new Error("This outpost cannot install packages");
  return parsePackageList(await fn(url.trim(), gitRef.trim(), update));
}

export async function uninstallPackage(id: string): Promise<PackageEntry[]> {
  const fn = native().uninstallPackage;
  if (typeof fn !== "function") throw new Error("This outpost cannot remove packages");
  return parsePackageList(await fn(id));
}

export async function packageSettings(id: string): Promise<PackageSettingsState | null> {
  const fn = native().packageSettings;
  if (typeof fn !== "function") return null;
  return parsePackageSettings(await fn(id));
}

/** Saves settings; a secret's `null` clears it, and a secret left blank is left as it was. */
export async function savePackageSettings(id: string, values: Record<string, string | boolean | null>): Promise<PackageSettingsState | null> {
  const fn = native().setPackageSettings;
  if (typeof fn !== "function") throw new Error("This outpost cannot save package settings");
  return parsePackageSettings(await fn(id, JSON.stringify(values)));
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
