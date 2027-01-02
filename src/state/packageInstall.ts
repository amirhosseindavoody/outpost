// Listing packages, turning them on or off, installing and updating them
// and changing their settings. The daemon keeps them in its user packages
// folder, so an installed package runs on the daemon's host in every
// workspace where it is on; the Settings view asks before it installs.
import type { Host } from "../host";
import { ask } from "../daemon";
import { parseList, parseOffer, parsePackageList, parsePackageSettings, type PackageEntry, type PackageOffer, type PackageSettingsState } from "../packages";

type Native = {
  listPackages?: () => Promise<string>;
  setPackageEnabled?: (id: string, enabled: boolean) => Promise<string>;
  uninstallPackage?: (id: string) => Promise<string>;
  packageSettings?: (id: string) => Promise<string>;
  setPackageSettings?: (id: string, values: string) => Promise<string>;
};

function native(host: Host): Native {
  return host as unknown as Native;
}

/** The packages of this host and the workspace; empty with a daemon that has none. */
export async function listPackages(host: Host): Promise<PackageEntry[]> {
  const fn = native(host).listPackages;
  if (typeof fn !== "function") return [];
  return parsePackageList(await fn());
}

export async function setPackageEnabled(host: Host, id: string, enabled: boolean): Promise<PackageEntry[]> {
  const fn = native(host).setPackageEnabled;
  if (typeof fn !== "function") throw new Error("This outpost cannot turn packages on or off");
  return parsePackageList(await fn(id, enabled));
}

/** What installing gave: the new list, or the packages of a source that has several. */
export type Installed = { packages: PackageEntry[] } | { offers: PackageOffer[] };

/**
 * Installs from a Git URL, a folder or ZIP on the workspace's host,
 * `official:<id>`, or `installed:<id>` to update one from where it came.
 */
export async function installPackage(host: Host, source: string, options: { gitRef?: string; update?: boolean; only?: string[] } = {}): Promise<Installed> {
  const reply = await ask(host, "install_package", {
    source: source.trim(),
    ...(options.gitRef?.trim() ? { git_ref: options.gitRef.trim() } : {}),
    update: options.update ?? false,
    only: options.only ?? [],
  });
  return reply.type === "package_offers" ? { offers: parseList(reply.offers, parseOffer) } : { packages: parsePackageList(JSON.stringify(reply)) };
}

/** The packages of the official list. */
export async function officialPackages(host: Host): Promise<PackageOffer[]> {
  return parseList((await ask(host, "package_catalog", {})).offers, parseOffer);
}

/** Installed packages with something newer at their source: id to version, empty when only a commit is newer. */
export async function packageUpdates(host: Host): Promise<Record<string, string>> {
  const { updates } = await ask(host, "package_updates", {});
  return Object.fromEntries((Array.isArray(updates) ? updates : []).map((update) => [update.id, update.version ?? ""]));
}

export async function uninstallPackage(host: Host, id: string): Promise<PackageEntry[]> {
  const fn = native(host).uninstallPackage;
  if (typeof fn !== "function") throw new Error("This outpost cannot remove packages");
  return parsePackageList(await fn(id));
}

export async function packageSettings(host: Host, id: string): Promise<PackageSettingsState | null> {
  const fn = native(host).packageSettings;
  if (typeof fn !== "function") return null;
  return parsePackageSettings(await fn(id));
}

/** Saves settings; a secret's `null` clears it, and a secret left blank is left as it was. */
export async function savePackageSettings(host: Host, id: string, values: Record<string, string | boolean | null>): Promise<PackageSettingsState | null> {
  const fn = native(host).setPackageSettings;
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
