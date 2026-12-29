/** Terminals that share a row of tabs. The panel shows its groups side by side or stacked. */
export type TerminalGroup<T extends { id: string }> = { key: number; tabs: T[]; active: string | null };

/** More groups than this leave none enough room. */
export const MAX_GROUPS = 4;

type Pick<T> = (tabs: T[]) => string | null;

export function groupOf<T extends { id: string }>(groups: TerminalGroup<T>[], id: string | null): number {
  return groups.findIndex((group) => group.tabs.some((tab) => tab.id === id));
}

/** The groups without tab `id`; a group left empty goes. `pick` says which tab shows instead. */
export function withoutTab<T extends { id: string }>(groups: TerminalGroup<T>[], id: string, pick: Pick<T>): TerminalGroup<T>[] {
  return groups
    .map((group) => {
      if (!group.tabs.some((tab) => tab.id === id)) return group;
      const tabs = group.tabs.filter((tab) => tab.id !== id);
      return { ...group, tabs, active: group.active === id ? pick(tabs) : group.active };
    })
    .filter((group) => group.tabs.length > 0);
}

/** Puts `tab` in a group of its own after the group of `beside`, or in the next group when there is no room for one more. */
export function inNewGroup<T extends { id: string }>(groups: TerminalGroup<T>[], tab: T, beside: string | null, key: number): TerminalGroup<T>[] {
  const at = Math.max(0, groupOf(groups, beside));
  if (groups.length >= MAX_GROUPS) {
    const next = (at + 1) % groups.length;
    return groups.map((group, index) => index === next ? { ...group, tabs: [...group.tabs, tab], active: tab.id } : group);
  }
  return [...groups.slice(0, at + 1), { key, tabs: [tab], active: tab.id }, ...groups.slice(at + 1)];
}

/** Moves tab `id` to the next group, or to a new one when it is in the only group or `alone` asks for it. */
export function moveTab<T extends { id: string }>(groups: TerminalGroup<T>[], id: string, alone: boolean, key: number, pick: Pick<T>): TerminalGroup<T>[] | null {
  const from = groupOf(groups, id);
  const tab = groups[from]?.tabs.find((item) => item.id === id);
  if (!tab) return null;
  if (alone || groups.length === 1) {
    if (groups[from]!.tabs.length < 2 || groups.length >= MAX_GROUPS) return null;
    const rest = withoutTab(groups, id, pick);
    return [...rest.slice(0, from + 1), { key, tabs: [tab], active: id }, ...rest.slice(from + 1)];
  }
  const target = groups[(from + 1) % groups.length]!.key;
  return withoutTab(groups, id, pick).map((group) => group.key === target ? { ...group, tabs: [...group.tabs, tab], active: id } : group);
}
