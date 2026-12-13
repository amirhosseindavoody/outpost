import type { DockAreaLayout, DockNode } from "nsh/base";

export type EditorSplitSide = "right" | "bottom";
export type BulkCloseKind = "others" | "right" | "saved" | "all";

export type PersistedEditorNode =
  | { type: "split"; axis: "horizontal" | "vertical"; children: PersistedEditorNode[]; sizes?: (number | null)[] }
  | { type: "tabs"; panels: string[]; activeIndex?: number };

export type PersistedEditorLayout = {
  center: PersistedEditorNode;
};

/** Collect all panel IDs in tree order across all tab groups. */
export function collectNodePanels(node: DockNode): string[] {
  if (node.type === "tabs") return [...node.panels];
  return node.children.flatMap(collectNodePanels);
}

/** Collect displayed panel IDs mapped by group key/position for active-change detection. */
function collectActivePanels(node: DockNode, out: Array<{ id?: number; active: string | null }> = []) {
  if (node.type === "tabs") {
    const idx = Math.max(0, Math.min(node.activeIndex ?? 0, Math.max(0, node.panels.length - 1)));
    out.push({ id: node.id, active: node.panels[idx] ?? null });
    return out;
  }
  for (const child of node.children) collectActivePanels(child, out);
  return out;
}

/** Detect which panel just became active in a DockArea layout transition. */
export function diffActivatedPanel(previous: DockAreaLayout | null, next: DockAreaLayout): string | null {
  if (!previous) {
    return collectActivePanels(next.center).find((entry) => entry.active)?.active ?? null;
  }
  const prevEntries = collectActivePanels(previous.center);
  const nextEntries = collectActivePanels(next.center);
  for (let i = 0; i < nextEntries.length; i++) {
    const entry = nextEntries[i];
    const match = entry.id !== undefined
      ? prevEntries.find((candidate) => candidate.id === entry.id)
      : prevEntries[i];
    if (entry.active && (!match || match.active !== entry.active)) {
      return entry.active;
    }
  }
  return null;
}

/** Keep pinned panels ordered before unpinned panels inside a single list without shuffling either partition. */
function sortPinnedPanels(panels: string[], pinned: ReadonlySet<string>): { panels: string[]; changed: boolean } {
  const head = panels.filter((panel) => pinned.has(panel));
  const tail = panels.filter((panel) => !pinned.has(panel));
  const sorted = [...head, ...tail];
  const changed = sorted.some((panel, idx) => panel !== panels[idx]);
  return { panels: sorted, changed };
}

/** Enforce pinned-before-unpinned ordering across every tab group in a DockNode. */
export function applyPinnedOrder(node: DockNode, pinned: ReadonlySet<string>): DockNode {
  if (node.type === "tabs") {
    const activePanel = node.panels[Math.max(0, Math.min(node.activeIndex ?? 0, Math.max(0, node.panels.length - 1)))];
    const { panels, changed } = sortPinnedPanels(node.panels, pinned);
    if (!changed) return node;
    const nextIndex = activePanel ? panels.indexOf(activePanel) : 0;
    return { ...node, panels, activeIndex: Math.max(0, nextIndex) };
  }
  let updated = false;
  const children = node.children.map((child) => {
    const next = applyPinnedOrder(child, pinned);
    if (next !== child) updated = true;
    return next;
  });
  return updated ? { ...node, children } : node;
}

function pruneNode(node: DockNode, openSet: ReadonlySet<string>, seen: Set<string>): DockNode | null {
  if (node.type === "tabs") {
    const previousActive = node.panels[node.activeIndex ?? 0] ?? null;
    const panels: string[] = [];
    for (const panel of node.panels) {
      if (openSet.has(panel) && !seen.has(panel)) {
        seen.add(panel);
        panels.push(panel);
      }
    }
    if (!panels.length) return null;
    const activeIdx = previousActive ? panels.indexOf(previousActive) : -1;
    const clamped = activeIdx >= 0 ? activeIdx : Math.min(node.activeIndex ?? 0, panels.length - 1);
    return { ...node, panels, activeIndex: Math.max(0, clamped) };
  }
  const children: DockNode[] = [];
  const sizes: Array<number | null> = [];
  for (let i = 0; i < node.children.length; i++) {
    const child = pruneNode(node.children[i], openSet, seen);
    if (child) {
      children.push(child);
      if (node.sizes && i < node.sizes.length) sizes.push(node.sizes[i]);
    }
  }
  if (!children.length) return null;
  if (children.length === 1) return children[0];
  return {
    ...node,
    children,
    sizes: sizes.length === children.length ? sizes : undefined,
  };
}

function appendMissingPanels(
  node: DockNode,
  missing: string[],
  activePath: string | null,
  pinned: ReadonlySet<string>,
): { node: DockNode; inserted: boolean } {
  if (!missing.length) return { node, inserted: true };
  if (node.type === "tabs") {
    if (activePath && node.panels.includes(activePath)) {
      const combined = sortPinnedPanels([...node.panels, ...missing], pinned).panels;
      const focusTarget = missing[missing.length - 1];
      return { node: { ...node, panels: combined, activeIndex: Math.max(0, combined.indexOf(focusTarget)) }, inserted: true };
    }
    return { node, inserted: false };
  }
  for (let i = 0; i < node.children.length; i++) {
    const res = appendMissingPanels(node.children[i], missing, activePath, pinned);
    if (res.inserted) {
      const children = node.children.slice();
      children[i] = res.node;
      return { node: { ...node, children }, inserted: true };
    }
  }
  return { node, inserted: false };
}

function appendToFirstGroup(node: DockNode, missing: string[], pinned: ReadonlySet<string>): DockNode {
  if (node.type === "tabs") {
    const combined = sortPinnedPanels([...node.panels, ...missing], pinned).panels;
    const focusTarget = missing[missing.length - 1];
    return { ...node, panels: combined, activeIndex: Math.max(0, combined.indexOf(focusTarget)) };
  }
  const children = node.children.slice();
  children[0] = appendToFirstGroup(children[0], missing, pinned);
  return { ...node, children };
}

/** Reconcile a controlled DockAreaLayout with the open buffer list, active buffer, and pinned tabs. */
export function syncEditorLayout(
  current: DockAreaLayout | null,
  openPaths: string[],
  activePath: string | null,
  pinned: ReadonlySet<string>,
): DockAreaLayout | null {
  if (!openPaths.length) return null;
  const openSet = new Set(openPaths);
  const seen = new Set<string>();
  let center: DockNode | null = current ? pruneNode(current.center, openSet, seen) : null;
  const missing = openPaths.filter((path) => !seen.has(path));

  if (!center) {
    const panels = sortPinnedPanels(openPaths, pinned).panels;
    const activeIndex = activePath ? Math.max(0, panels.indexOf(activePath)) : 0;
    return { center: { type: "tabs", panels, activeIndex } };
  }
  if (missing.length) {
    const targeted = appendMissingPanels(center, missing, activePath, pinned);
    center = targeted.inserted ? targeted.node : appendToFirstGroup(center, missing, pinned);
  }
  center = applyPinnedOrder(center, pinned);
  if (activePath) center = selectPanelInNode(center, activePath);
  return { center };
}

export function selectPanelInNode(node: DockNode, path: string): DockNode {
  if (node.type === "tabs") {
    const index = node.panels.indexOf(path);
    return index >= 0 && node.activeIndex !== index ? { ...node, activeIndex: index } : node;
  }
  let changed = false;
  const children = node.children.map((child) => {
    const next = selectPanelInNode(child, path);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

export function selectPanelInLayout(layout: DockAreaLayout | null, path: string): DockAreaLayout | null {
  if (!layout) return null;
  const center = selectPanelInNode(layout.center, path);
  return center === layout.center ? layout : { ...layout, center };
}

/** Swap a panel ID in-place (for example promoting an untitled buffer to a saved path). */
export function replacePanelInLayout(
  layout: DockAreaLayout | null,
  oldPath: string,
  newPath: string,
): DockAreaLayout | null {
  if (!layout || oldPath === newPath) return layout;
  function visit(node: DockNode): DockNode {
    if (node.type === "tabs") {
      if (!node.panels.includes(oldPath)) return node;
      const panels = node.panels.map((panel) => (panel === oldPath ? newPath : panel));
      return { ...node, panels };
    }
    let changed = false;
    const children = node.children.map((child) => {
      const next = visit(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  }
  const center = visit(layout.center);
  return center === layout.center ? layout : { ...layout, center };
}

/** Find the tab group currently containing `path`. */
export function findGroupForPanel(node: DockNode, path: string): { id?: number; panels: string[]; activeIndex: number } | null {
  if (node.type === "tabs") {
    if (!node.panels.includes(path)) return null;
    return { id: node.id, panels: node.panels, activeIndex: node.activeIndex ?? 0 };
  }
  for (const child of node.children) {
    const found = findGroupForPanel(child, path);
    if (found) return found;
  }
  return null;
}

/** Move `path` left (-1) or right (+1) within its tab group, keeping pinned tabs grouped first. */
export function movePanelInGroup(
  layout: DockAreaLayout | null,
  path: string,
  delta: -1 | 1,
  pinned: ReadonlySet<string>,
): DockAreaLayout | null {
  if (!layout) return null;
  function visit(node: DockNode): DockNode {
    if (node.type === "tabs") {
      const index = node.panels.indexOf(path);
      if (index < 0) return node;
      const target = index + delta;
      if (target < 0 || target >= node.panels.length) return node;
      if (pinned.has(path) !== pinned.has(node.panels[target])) return node;
      const panels = node.panels.slice();
      panels[index] = panels[target];
      panels[target] = path;
      return { ...node, panels, activeIndex: target };
    }
    if (node.type === "split" && node.children.length === 1) {
      return visit(node.children[0]);
    }
    let changed = false;
    const children = node.children.map((child) => {
      const next = visit(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  }
  const center = visit(layout.center);
  return center === layout.center ? layout : { ...layout, center };
}

/** Split the active tab into a new horizontal ("right") or vertical ("bottom") tab group. */
export function splitPanelInLayout(
  layout: DockAreaLayout | null,
  path: string,
  side: EditorSplitSide,
): DockAreaLayout | null {
  if (!layout) return null;
  function visit(node: DockNode): DockNode {
    if (node.type === "tabs") {
      if (!node.panels.includes(path) || node.panels.length < 2) return node;
      const idx = node.panels.indexOf(path);
      const remaining = node.panels.filter((panel) => panel !== path);
      const nextActive = Math.min(idx, remaining.length - 1);
      return {
        type: "split",
        axis: side === "right" ? "horizontal" : "vertical",
        children: [
          { type: "tabs", panels: remaining, activeIndex: Math.max(0, nextActive) },
          { type: "tabs", panels: [path], activeIndex: 0 },
        ],
      };
    }
    if (node.type === "split" && node.children.length === 1) {
      return visit(node.children[0]);
    }
    let changed = false;
    const children = node.children.map((child) => {
      const next = visit(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...node, children } : node;
  }
  const center = visit(layout.center);
  return center === layout.center ? layout : { ...layout, center };
}

/** Compute ordered paths targeted by a bulk-close command, honoring pinned tabs. */
export function bulkCloseTargets(
  layout: DockAreaLayout | null,
  openPaths: string[],
  pinned: ReadonlySet<string>,
  kind: BulkCloseKind,
  targetPath: string | null,
  isDirty: (path: string) => boolean,
): string[] {
  if (kind === "all") return layout ? collectNodePanels(layout.center) : [...openPaths];
  const groupPanels = targetPath && layout ? findGroupForPanel(layout.center, targetPath)?.panels ?? openPaths : openPaths;
  if (kind === "others") {
    return groupPanels.filter((path) => path !== targetPath && !pinned.has(path));
  }
  if (kind === "right") {
    if (!targetPath) return [];
    const idx = groupPanels.indexOf(targetPath);
    if (idx < 0) return [];
    return groupPanels.slice(idx + 1).filter((path) => !pinned.has(path));
  }
  return groupPanels.filter((path) => !pinned.has(path) && !isDirty(path));
}

function serializeNode(node: DockNode): PersistedEditorNode {
  if (node.type === "tabs") {
    const out: PersistedEditorNode = { type: "tabs", panels: [...node.panels] };
    if (typeof node.activeIndex === "number" && node.activeIndex > 0) out.activeIndex = node.activeIndex;
    return out;
  }
  if (node.children.length === 1) {
    return serializeNode(node.children[0]);
  }
  const out: PersistedEditorNode = {
    type: "split",
    axis: node.axis === "vertical" ? "vertical" : "horizontal",
    children: node.children.map(serializeNode),
  };
  if (Array.isArray(node.sizes) && node.sizes.length === out.children.length) {
    out.sizes = node.sizes.map((size) => (typeof size === "number" && Number.isFinite(size) ? size : null));
  }
  return out;
}

/** Strip transient numeric DockArea IDs for stable state persistence. */
export function serializeDockLayout(layout: DockAreaLayout | null): PersistedEditorLayout | undefined {
  if (!layout) return undefined;
  return { center: serializeNode(layout.center) };
}
