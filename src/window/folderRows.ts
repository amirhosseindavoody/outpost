// What the folder picker lists for a text: a path in the making, or the name
// of a machine.
import { fuzzy } from "../fuzzy";
import { isHostName, machineLabel, splitTarget, targetOn } from "./machines";

/** The folders in `path` as the daemon of a machine names them. */
export type Listing = { path: string; parent?: string; home?: string; folders: Array<{ name: string; repository?: boolean }>; files?: string[]; truncated?: boolean };

export type FolderRow =
  | { kind: "recent"; target: string; name: string; path: string }
  /** Opens the folder that is listed. */
  | { kind: "open"; target: string; path: string }
  | { kind: "up"; path: string }
  | { kind: "folder"; path: string; name: string; repository: boolean }
  /** A file, which opens in the workspace on screen. */
  | { kind: "file"; path: string; name: string }
  | { kind: "machine"; machine: string; label: string; added: boolean }
  | { kind: "connect"; machine: string }
  /** A whole target that was typed or pasted. */
  | { kind: "target"; target: string };

const RECENT = 5;

/** The folder that a typed path is in, as far as it is written, and the part of a name after it. */
export function splitPath(text: string): { folder: string; name: string } {
  const typed = text.trimStart();
  const path = /^[A-Za-z]:/.test(typed) ? typed.replaceAll("\\", "/") : typed;
  if (path === "~" || path === "") return { folder: "~/", name: "" };
  const cut = path.lastIndexOf("/") + 1;
  return cut ? { folder: path.slice(0, cut), name: path.slice(cut) } : { folder: "~/", name: path };
}

export const joinPath = (folder: string, name: string): string => (folder.endsWith("/") ? folder + name : `${folder}/${name}`);

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** `path` with `~` for the home folder, as it is written in the input. */
export function shortPath(path: string, home: string | undefined): string {
  if (!home || home === "/") return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** What was typed or pasted after a path and starts one of its own: `~//srv` is `/srv`, and `~/lab:/srv` a place on `lab`. */
export function restarted(text: string): string {
  const again = /^.+\/(~|~\/.*|\/.*|[A-Za-z]:[\\/].*)$/.exec(text) ?? /^~\/([^\/\s:]{2,}:[~\/].*)$/.exec(text);
  return again ? again[1]! : text;
}

/** Where the picker starts on `machine`: beside the folder that is open or was opened last there. */
export function startFolder(machine: string, current: string | null, recent: readonly string[]): string {
  for (const target of [...(current === null ? [] : [current]), ...recent]) {
    const at = splitTarget(target);
    const cut = at.path.replace(/(.)\/+$/, "$1").lastIndexOf("/");
    if (at.machine === machine && cut >= 0) return at.path.slice(0, cut + 1);
  }
  return "~/";
}

/** The rows for a path on `machine`: recent folders on top, then the folder itself and those in it. */
export function folderRows(given: { machine: string; text: string; listing: Listing | null; /** The text is the one that the picker began with. */ fresh: boolean; recent: readonly string[]; open: readonly string[] }): FolderRow[] {
  const { machine, text, listing } = given;
  const { name } = splitPath(text);
  const typed = splitTarget(text.trim());
  if (typed.machine && typed.path) return [{ kind: "target", target: text.trim() }];

  const rows: FolderRow[] = [];
  for (const target of given.recent) {
    const at = splitTarget(target);
    if (at.machine !== machine || given.open.includes(target)) continue;
    if (!given.fresh && !(name && fuzzy(at.path, name))) continue;
    rows.push({ kind: "recent", target, name: baseName(at.path), path: at.path });
    if (rows.length === RECENT) break;
  }
  if (!listing) return rows;
  const needle = name.toLowerCase();
  const fits = (candidate: string) => {
    const lower = candidate.toLowerCase();
    return lower.startsWith(needle) ? 0 : lower.includes(needle) ? 1 : fuzzy(candidate, name) ? 2 : 3;
  };
  type Inside = Extract<FolderRow, { kind: "folder" | "file" }>;
  const inside = [
    ...listing.folders.map((item): Inside => ({ kind: "folder", path: joinPath(listing.path, item.name), name: item.name, repository: item.repository === true })),
    ...(listing.files ?? []).map((file): Inside => ({ kind: "file", path: joinPath(listing.path, file), name: file })),
  ]
    .filter((item) => item.name.startsWith(".") === name.startsWith("."))
    .map((item) => ({ item, rank: name ? fits(item.name) : 0 }))
    .filter(({ rank }) => rank < 3)
    .sort((one, other) => one.rank - other.rank)
    .map(({ item }) => item);
  if (!name) {
    rows.push({ kind: "open", target: targetOn(machine, listing.path), path: listing.path });
    if (listing.parent) rows.push({ kind: "up", path: listing.parent });
  }
  return [...rows, ...inside];
}

/** The rows while a machine is chosen: those of the window, then those of the SSH settings. */
export function machineRows(given: { text: string; machines: readonly string[]; known: readonly string[] }): FolderRow[] {
  const text = given.text.trim();
  const typed = splitTarget(text);
  const named = /^(wsl|container):[^:/~\s]+$/.test(text);
  if ((typed.machine && typed.path && !named) || /^(~|\/|[A-Za-z]:[\\/])/.test(text)) return [{ kind: "target", target: text }];
  const row = (added: boolean) => (machine: string): FolderRow => ({ kind: "machine", machine, label: machineLabel(machine), added });
  const all = [...given.machines.map(row(true)), ...given.known.filter((machine) => !given.machines.includes(machine)).map(row(false))];
  const is = (item: FolderRow) => item.kind === "machine" && item.machine === text;
  const exact = all.some(is);
  const found = (text ? all.filter((item) => item.kind === "machine" && fuzzy(item.label, text)) : all).sort((one, other) => Number(is(other)) - Number(is(one)));
  return text && !exact && (named || isHostName(text)) ? [...found, { kind: "connect", machine: text }] : found;
}
