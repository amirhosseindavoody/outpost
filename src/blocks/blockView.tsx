// A package block's view (src/../crates/outpostd/src/runtime.rs): the tree
// its program pushed last, drawn with outpost's own components. The block
// pushes a new tree whenever it likes; the window asks for it again (`view`)
// when the daemon says blocks changed. Buttons, list rows and tree rows call
// the block's methods, with what the inputs hold.
//
// A tree is {"title"?, "items": [...]}; an item is one of
//   text      {text, style: body | heading | muted | code}
//   markdown  {text}
//   code      {text, language?}
//   list      {items: [label | {label, detail?, method?, args?}]}
//   table     {columns, rows}
//   tree      {nodes: [{label, detail?, icon?, children?, method?, args?}]}
//   input     {name, label?, value?, placeholder?}
//   button    {label, method, args?, primary?}
//   toolbar   {items: [button…]}
//   image     {path}
// Unknown items are dropped, so a newer block still draws the rest.

import { Scroll, Text, View, cleanup, effect, signal } from "nsh";
import { Button as Pressable, Input, TextView } from "nsh/base";
import { ICONS, Icon, type IconName } from "../Icon";
import { FileIcon } from "../fileIcons";
import { Button, WorkingDots, colors, font, fontSize, layout, radius, space } from "../ui";
import { watchWorkspaceEvents } from "../workspaceEvents";
import { callBlock, daemonBlocks } from "./daemon";
import { fsStat, type FileStat } from "./fs";
import { ImageViewer } from "./viewers";
import { px } from "../uiScale";
import { useHost } from "../host";

export type Action = { method: string; args: Record<string, unknown> };
export type ListEntry = { label: string; detail?: string; action?: Action };
export type TreeNode = { label: string; detail?: string; icon?: string; children: TreeNode[]; action?: Action };
export type ButtonItem = { type: "button"; label: string; method: string; args: Record<string, unknown>; primary: boolean };

export type ViewItem =
  | { type: "text"; text: string; style: "body" | "heading" | "muted" | "code" }
  | { type: "markdown"; text: string }
  | { type: "code"; text: string; language: string }
  | { type: "list"; items: ListEntry[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "tree"; nodes: TreeNode[] }
  | { type: "input"; name: string; label?: string; value: string; placeholder?: string }
  | ButtonItem
  | { type: "toolbar"; items: ButtonItem[] }
  | { type: "image"; path: string };

export type BlockViewTree = { title?: string; items: ViewItem[] };

const MAX_ITEMS = 200;
const MAX_ROWS = 500;
const MAX_NODES = 2000;
const MAX_TEXT = 256 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function action(value: Record<string, unknown>): Action | undefined {
  if (typeof value.method !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(value.method)) return undefined;
  return { method: value.method, args: isRecord(value.args) ? value.args : {} };
}

function parseButton(value: unknown): ButtonItem | null {
  if (!isRecord(value) || typeof value.label !== "string") return null;
  const act = action(value);
  if (!act) return null;
  return { type: "button", label: value.label, method: act.method, args: act.args, primary: value.primary === true };
}

function parseNodes(value: unknown, budget: { left: number }): TreeNode[] {
  if (!Array.isArray(value)) return [];
  const out: TreeNode[] = [];
  for (const item of value) {
    if (budget.left <= 0) break;
    if (!isRecord(item) || text(item.label) === null) continue;
    budget.left -= 1;
    const node: TreeNode = { label: text(item.label)!, children: parseNodes(item.children, budget) };
    const detail = text(item.detail);
    if (detail !== null) node.detail = detail;
    if (typeof item.icon === "string") node.icon = item.icon;
    const act = action(item);
    if (act) node.action = act;
    out.push(node);
  }
  return out;
}

function parseItem(value: unknown): ViewItem | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "text": {
      const body = text(value.text);
      if (body === null) return null;
      const style = value.style === "heading" || value.style === "muted" || value.style === "code" ? value.style : "body";
      return { type: "text", text: body, style };
    }
    case "markdown": {
      const body = text(value.text);
      return body === null ? null : { type: "markdown", text: body };
    }
    case "code": {
      const body = text(value.text);
      if (body === null) return null;
      const language = typeof value.language === "string" && /^[A-Za-z0-9_+-]{1,32}$/.test(value.language) ? value.language : "";
      return { type: "code", text: body, language };
    }
    case "list": {
      if (!Array.isArray(value.items)) return null;
      const items = value.items.slice(0, MAX_ROWS).flatMap((item): ListEntry[] => {
        const plain = text(item);
        if (plain !== null) return [{ label: plain }];
        if (!isRecord(item) || text(item.label) === null) return [];
        const entry: ListEntry = { label: text(item.label)! };
        const detail = text(item.detail);
        if (detail !== null) entry.detail = detail;
        const act = action(item);
        if (act) entry.action = act;
        return [entry];
      });
      return { type: "list", items };
    }
    case "table": {
      if (!Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
      const columns = value.columns.map((column) => text(column) ?? "");
      const rows = value.rows
        .slice(0, MAX_ROWS)
        .filter(Array.isArray)
        .map((row) => columns.map((_, index) => text((row as unknown[])[index]) ?? ""));
      return { type: "table", columns, rows };
    }
    case "tree":
      return { type: "tree", nodes: parseNodes(value.nodes, { left: MAX_NODES }) };
    case "input": {
      if (typeof value.name !== "string" || !value.name) return null;
      const item: ViewItem = { type: "input", name: value.name, value: text(value.value) ?? "" };
      if (typeof value.label === "string") item.label = value.label;
      if (typeof value.placeholder === "string") item.placeholder = value.placeholder;
      return item;
    }
    case "button":
      return parseButton(value);
    case "toolbar": {
      if (!Array.isArray(value.items)) return null;
      return { type: "toolbar", items: value.items.slice(0, 20).map(parseButton).filter((item): item is ButtonItem => item !== null) };
    }
    case "image": {
      if (typeof value.path !== "string" || !value.path) return null;
      return { type: "image", path: value.path };
    }
    default:
      return null;
  }
}

/** The tree a block pushed, or null when it isn't one. */
export function parseBlockView(value: unknown): BlockViewTree | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  const items = value.items.slice(0, MAX_ITEMS).map(parseItem).filter((item): item is ViewItem => item !== null);
  const tree: BlockViewTree = { items };
  if (typeof value.title === "string") tree.title = value.title;
  return tree;
}

/** The arguments a button or row sends: its own and the inputs by name. */
export function actionArgs(act: Action, inputs: Record<string, string>): Record<string, unknown> {
  return { ...act.args, inputs: { ...inputs } };
}

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function ImageItem(props: { path: string }) {
  const workspaceHost = useHost();
  const stat = signal<FileStat | null>(null);
  const failure = signal("");
  effect(() => {
    fsStat(workspaceHost, props.path).then((value) => stat.set(value), (error) => failure.set(errorText(error)));
  });
  return (
    <View style={{ height: px(240), borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
      <If when={stat()} else={<Text style={{ padding: space.base, color: colors.muted, fontSize: fontSize.sm }}>{failure() || props.path}</Text>}>
        <ImageViewer path={props.path} stat={stat()!} />
      </If>
    </View>
  );
}

function TreeRows(props: { nodes: TreeNode[]; depth: number; testID: string; disabled: boolean; onAction: (act: Action) => void }) {
  return (
    <Each of={props.nodes}>
      {(node, index) => (
        <View>
          <Pressable
            testID={`${props.testID}-${index()}`}
            disabled={props.disabled || !node().action}
            onPress={() => { const act = node().action; if (act) props.onAction(act); }}
            style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: px(24), paddingLeft: space.base + props.depth * px(14), borderRadius: radius.base }}
          >
            {node().icon && node().icon! in ICONS
              ? <Icon name={node().icon as IconName} size={layout.iconSm} color={colors.muted} />
              : <FileIcon name={node().label} kind={node().children.length ? "directory" : "file"} size={layout.iconSm} />}
            <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.base }}>{node().label}</Text>
            <If when={node().detail}>
              <Text style={{ color: colors.muted, fontSize: fontSize.sm, paddingRight: space.base }}>{node().detail}</Text>
            </If>
          </Pressable>
          <If when={node().children.length > 0}>
            <TreeRows nodes={node().children} depth={props.depth + 1} testID={`${props.testID}-${index()}`} disabled={props.disabled} onAction={props.onAction} />
          </If>
        </View>
      )}
    </Each>
  );
}

const markdownStyles = () => ({
  root: { color: colors.foreground, fontSize: fontSize.base, gap: space.cozy },
  link: { color: colors.primary },
  code: { fontFamily: font.mono, backgroundColor: colors.accent },
  codeBlock: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md },
  codeBlockCode: { fontFamily: font.mono, padding: space.comfy },
});

/** Draws a view's items. */
export function ViewItems(props: {
  items: ViewItem[];
  inputs: Record<string, string>;
  busy: boolean;
  testID: string;
  onInput: (name: string, value: string) => void;
  onAction: (act: Action) => void;
}) {
  const button = (item: ButtonItem) => (
    <Button
      testID={`${props.testID}-button-${item.method}`}
      label={item.label}
      variant={item.primary ? "primary" : "secondary"}
      disabled={props.busy}
      onPress={() => props.onAction({ method: item.method, args: item.args })}
    />
  );
  return (
    <Each of={props.items}>
      {(item, index) => {
        const key = () => `${props.testID}-item-${index()}`;
        const current = item();
        switch (current.type) {
          case "text":
            return (
              <Text
                testID={key()}
                style={{
                  color: current.style === "muted" ? colors.muted : colors.foreground,
                  fontSize: current.style === "heading" ? fontSize.lg : fontSize.base,
                  fontWeight: current.style === "heading" ? 600 : 400,
                  fontFamily: current.style === "code" ? font.mono : undefined,
                }}
              >
                {current.text}
              </Text>
            );
          case "markdown":
            return <TextView testID={key()} markdown={current.text} selectable styles={markdownStyles()} />;
          case "code":
            return <TextView testID={key()} markdown={"```" + current.language + "\n" + current.text.replace(/```/g, "``\u200b`") + "\n```"} selectable styles={markdownStyles()} />;
          case "list":
            return (
              <View testID={key()} style={{ gap: px(2) }}>
                <Each of={current.items}>
                  {(entry, row) => (
                    <Pressable
                      testID={`${key()}-${row()}`}
                      disabled={props.busy || !entry().action}
                      onPress={() => { const act = entry().action; if (act) props.onAction(act); }}
                      style={{ flexDirection: "row", gap: space.base, paddingVertical: px(3), borderBottomWidth: 1, borderColor: colors.border }}
                    >
                      <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.base }}>{entry().label}</Text>
                      <If when={entry().detail}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{entry().detail}</Text>
                      </If>
                    </Pressable>
                  )}
                </Each>
              </View>
            );
          case "table": {
            const cell = () => ({ flex: 1, minWidth: px(80), paddingHorizontal: space.base, paddingVertical: px(3) });
            return (
              <View testID={key()} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, overflow: "hidden" }}>
                <View style={{ flexDirection: "row", backgroundColor: colors.surface }}>
                  <Each of={current.columns}>
                    {(column) => <Text class="truncate" style={{ ...cell(), color: colors.muted, fontSize: fontSize.sm, fontWeight: 600 }}>{column()}</Text>}
                  </Each>
                </View>
                <Each of={current.rows}>
                  {(row) => (
                    <View style={{ flexDirection: "row", borderTopWidth: 1, borderColor: colors.border }}>
                      <Each of={row()}>
                        {(value) => <Text class="truncate" style={{ ...cell(), color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono }}>{value()}</Text>}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            );
          }
          case "tree":
            return (
              <View testID={key()}>
                <TreeRows nodes={current.nodes} depth={0} testID={key()} disabled={props.busy} onAction={props.onAction} />
              </View>
            );
          case "input": {
            const name = current.name;
            return (
              <View style={{ gap: space.cozy }}>
                <If when={current.label}>
                  <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{current.label}</Text>
                </If>
                <Input
                  testID={`${props.testID}-input-${name}`}
                  value={props.inputs[name] ?? ""}
                  placeholder={current.placeholder}
                  autoCorrect={false}
                  autoCapitalize="none"
                  onChange={({ value }) => props.onInput(name, value)}
                  style={{ color: colors.foreground, fontSize: fontSize.base, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.base, paddingVertical: px(4) }}
                />
              </View>
            );
          }
          case "button":
            return <View style={{ flexDirection: "row" }}>{button(current)}</View>;
          case "toolbar":
            return (
              <View testID={key()} style={{ flexDirection: "row", flexWrap: "wrap", gap: space.cozy }}>
                <Each of={current.items}>{(entry) => button(entry())}</Each>
              </View>
            );
          default:
            return <ImageItem path={current.path} />;
        }
      }}
    </Each>
  );
}

type Answer = { tree?: unknown; title?: string; activity?: string | null; exited?: boolean; log?: string[] };

/** A package block in the dock: draws what its program pushes. */
export function PackageBlockView(props: { blockId: string; title: string; testID: string; compact?: boolean }) {
  const workspaceHost = useHost();
  const view = signal<BlockViewTree | null>(null);
  const title = signal(props.title);
  const exited = signal(false);
  const lastLog = signal("");
  const failure = signal("");
  const busy = signal(false);
  const inputs = signal<Record<string, string>>({});
  let disposed = false;
  let loading = false;
  let again = false;

  async function load() {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    try {
      do {
        again = false;
        const answer = await callBlock(workspaceHost, props.blockId, "view") as Answer;
        if (disposed) return;
        const tree = parseBlockView(answer.tree);
        view.set(tree);
        if (typeof answer.title === "string") title.set(answer.title);
        exited.set(answer.exited === true);
        lastLog.set(Array.isArray(answer.log) && answer.log.length ? String(answer.log[answer.log.length - 1]) : "");
        if (tree) {
          const next: Record<string, string> = {};
          for (const item of tree.items) if (item.type === "input") next[item.name] = inputs()[item.name] ?? item.value;
          inputs.set(next);
        }
        failure.set("");
      } while (again && !disposed);
    } catch (error) {
      if (!disposed) failure.set(errorText(error));
    } finally {
      loading = false;
    }
  }

  async function run(act: Action) {
    busy.set(true);
    failure.set("");
    try {
      await callBlock(workspaceHost, props.blockId, act.method, actionArgs(act, inputs()));
    } catch (error) {
      failure.set(errorText(error));
    } finally {
      busy.set(false);
    }
  }

  effect(() => {
    void props.blockId;
    void load();
  });
  const stop = watchWorkspaceEvents(workspaceHost, { blocks: () => void load() });
  cleanup(() => {
    disposed = true;
    stop();
  });

  const body = () => (
    <>
      <If when={failure() || exited()}>
        <View testID={props.testID + "-error"} style={{ flexDirection: "row", gap: space.cozy, alignItems: "flex-start" }}>
          <Icon name="circle-alert" size={layout.icon} color={colors.destructive} />
          <Text style={{ flex: 1, color: colors.destructive, fontSize: fontSize.sm }}>
            {failure() || `The block's program stopped${lastLog() ? `: ${lastLog()}` : "."}`}
          </Text>
        </View>
      </If>
      <ViewItems
        items={view()?.items ?? []}
        inputs={inputs()}
        busy={busy() || exited()}
        testID={props.testID}
        onInput={(name, value) => inputs.set({ ...inputs(), [name]: value })}
        onAction={(act) => void run(act)}
      />
      <If when={!view() && !failure() && !exited()}>
        <WorkingDots testID={props.testID + "-loading"} />
      </If>
    </>
  );

  if (props.compact) {
    // In the sidebar: no header of its own, and a height of its own.
    return (
      <Scroll testID={props.testID} style={{ maxHeight: px(360) }} contentStyle={{ paddingHorizontal: space.base, paddingBottom: space.cozy, gap: space.cozy }}>
        {body()}
      </Scroll>
    );
  }

  return (
    <View testID={props.testID} style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: px(30), paddingHorizontal: space.comfy, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
        <Icon name="package" size={layout.iconSm} color={colors.muted} />
        <Text testID={props.testID + "-title"} class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>
          {view()?.title ?? title()}
        </Text>
        <If when={busy()}>
          <WorkingDots testID={props.testID + "-busy"} />
        </If>
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: space.page, gap: space.comfy }}>
        {body()}
      </Scroll>
    </View>
  );
}

/**
 * A package's view block placed in the sidebar: a section with the kind's
 * title over the view of the one block of that kind the daemon started
 * with the workspace.
 */
export function PackageSidebarSection(props: { kind: string; title: string; testID: string }) {
  const workspaceHost = useHost();
  const id = signal<string | null>(null);
  const open = signal(true);
  let disposed = false;
  async function find() {
    try {
      const block = (await daemonBlocks(workspaceHost)).find((item) => item.kind === props.kind);
      if (!disposed) id.set(block?.id ?? null);
    } catch {
      if (!disposed) id.set(null);
    }
  }
  effect(() => {
    void props.kind;
    void find();
  });
  const stop = watchWorkspaceEvents(workspaceHost, { blocks: () => void find() });
  cleanup(() => {
    disposed = true;
    stop();
  });
  return (
    <View testID={props.testID} style={{ borderTopWidth: 1, borderColor: colors.border }}>
      <Pressable
        testID={props.testID + "-toggle"}
        accessibilityLabel={props.title}
        onPress={() => open.set(!open())}
        hoverStyle={{ backgroundColor: colors.accent }}
        style={{ height: layout.treeRowHeight, flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.base, borderRadius: radius.base }}
      >
        <Icon name={open() ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
        <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{props.title}</Text>
      </Pressable>
      <If when={open()}>
        <If when={id()} else={<Text style={{ color: colors.subtle, fontSize: fontSize.sm, paddingHorizontal: space.base, paddingBottom: space.cozy }}>Starting…</Text>}>
          <PackageBlockView blockId={id()!} title={props.title} testID={props.testID + "-view"} compact />
        </If>
      </If>
    </View>
  );
}
