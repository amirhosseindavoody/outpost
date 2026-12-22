// An extension's own block in the dock (contributes.blocks). A "form" block
// is drawn from the JSON its program prints for `render`: text, lists,
// tables, inputs, images and buttons that call the block's other methods.
// A "tui" block runs the program in a terminal instead (see App).
//
// The daemon runs the program, in trusted workspaces only, with
// `{"method", "args"}` on stdin; this view never runs anything itself.

import { Scroll, Text, View, effect, signal } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../Icon";
import { Button, WorkingDots, colors, font, fontSize, layout, radius, space } from "../ui";
import { callBlock } from "./daemon";
import { ImageViewer } from "./viewers";
import { fsStat, type FileStat } from "./fs";

export type FormItem =
  | { type: "text"; text: string; style: "body" | "heading" | "muted" | "code" }
  | { type: "list"; items: Array<{ label: string; detail?: string }> }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "input"; name: string; label?: string; value: string; placeholder?: string }
  | { type: "button"; label: string; method: string; args: Record<string, unknown>; primary: boolean }
  | { type: "image"; path: string };

export type FormView = { title?: string; items: FormItem[] };

const MAX_ITEMS = 200;
const MAX_ROWS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function parseItem(value: unknown): FormItem | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "text": {
      const body = text(value.text);
      if (body === null) return null;
      const style = value.style === "heading" || value.style === "muted" || value.style === "code" ? value.style : "body";
      return { type: "text", text: body, style };
    }
    case "list": {
      if (!Array.isArray(value.items)) return null;
      const items = value.items.slice(0, MAX_ROWS).flatMap((item) => {
        const plain = text(item);
        if (plain !== null) return [{ label: plain }];
        if (!isRecord(item) || text(item.label) === null) return [];
        const detail = text(item.detail);
        return [detail === null ? { label: text(item.label)! } : { label: text(item.label)!, detail }];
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
    case "input": {
      if (typeof value.name !== "string" || !value.name) return null;
      const item: FormItem = { type: "input", name: value.name, value: text(value.value) ?? "" };
      if (typeof value.label === "string") item.label = value.label;
      if (typeof value.placeholder === "string") item.placeholder = value.placeholder;
      return item;
    }
    case "button": {
      if (typeof value.label !== "string" || typeof value.method !== "string" || !value.method) return null;
      return { type: "button", label: value.label, method: value.method, args: isRecord(value.args) ? value.args : {}, primary: value.primary === true };
    }
    case "image": {
      if (typeof value.path !== "string" || !value.path) return null;
      return { type: "image", path: value.path };
    }
    default:
      return null;
  }
}

/** The view a block's `render` printed, or null when it printed something else.
 * Unknown item types are dropped, so a newer extension still draws the rest. */
export function parseFormView(value: unknown): FormView | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  const items = value.items.slice(0, MAX_ITEMS).map(parseItem).filter((item): item is FormItem => item !== null);
  const view: FormView = { items };
  if (typeof value.title === "string") view.title = value.title;
  return view;
}

/** The arguments a button sends: its own, the inputs by name, and the file
 * an opener opened the block on. */
export function buttonArgs(item: Extract<FormItem, { type: "button" }>, inputs: Record<string, string>, path?: string): Record<string, unknown> {
  const args: Record<string, unknown> = { ...item.args, inputs: { ...inputs } };
  if (path !== undefined) args.path = path;
  return args;
}

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function ImageItem(props: { path: string }) {
  const stat = signal<FileStat | null>(null);
  const failure = signal("");
  effect(() => {
    fsStat(props.path).then((value) => stat.set(value), (error) => failure.set(errorText(error)));
  });
  return (
    <View style={{ height: 240, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
      <If when={stat()} else={<Text style={{ padding: space.base, color: colors.muted, fontSize: fontSize.sm }}>{failure() || props.path}</Text>}>
        <ImageViewer path={props.path} stat={stat()!} />
      </If>
    </View>
  );
}

export function ExtensionBlockView(props: {
  /** The daemon's id for the block: `ext:<extension>/<block>`. */
  blockId: string;
  title: string;
  /** The file an opener opened the block on. */
  path?: string;
  testID: string;
}) {
  const view = signal<FormView | null>(null);
  const failure = signal("");
  const busy = signal(false);
  const inputs = signal<Record<string, string>>({});

  /** Draws `value`. Inputs keep what was typed unless a method just used it. */
  function show(value: unknown, keepInputs = true) {
    const parsed = parseFormView(value);
    if (!parsed) throw new Error(`${props.title} printed no view (it needs {"items": [...]})`);
    view.set(parsed);
    const next: Record<string, string> = {};
    for (const item of parsed.items) if (item.type === "input") next[item.name] = keepInputs ? inputs()[item.name] ?? item.value : item.value;
    inputs.set(next);
  }

  async function run(method: string, args: Record<string, unknown>) {
    busy.set(true);
    failure.set("");
    try {
      const result = await callBlock(props.blockId, method, args);
      // A method may answer with a new view; otherwise draw the block again.
      if (method === "render") show(result);
      else if (parseFormView(result)) show(result, false);
      else show(await callBlock(props.blockId, "render", props.path === undefined ? {} : { path: props.path }), false);
    } catch (error) {
      failure.set(errorText(error));
    } finally {
      busy.set(false);
    }
  }

  effect(() => {
    const path = props.path;
    void run("render", path === undefined ? {} : { path });
  });

  return (
    <View testID={props.testID} style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: 30, paddingHorizontal: space.comfy, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
        <Icon name="package" size={layout.iconSm} color={colors.muted} />
        <Text testID={props.testID + "-title"} class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm }}>
          {view()?.title ?? props.title}
        </Text>
        <If when={busy()}>
          <WorkingDots testID={props.testID + "-busy"} />
        </If>
        <Button testID={props.testID + "-refresh"} size="sm" variant="ghost" icon="refresh-cw" label="Refresh" disabled={busy()} onPress={() => void run("render", props.path === undefined ? {} : { path: props.path })} />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: space.page, gap: space.comfy }}>
        <If when={failure()}>
          <View testID={props.testID + "-error"} style={{ flexDirection: "row", gap: space.cozy, alignItems: "flex-start" }}>
            <Icon name="circle-alert" size={layout.icon} color={colors.destructive} />
            <Text style={{ flex: 1, color: colors.destructive, fontSize: fontSize.sm }}>{failure()}</Text>
          </View>
        </If>
        <Each of={view()?.items ?? []}>
          {(item, index) => {
            const key = () => `${props.testID}-item-${index()}`;
            const current = item();
            if (current.type === "text") {
              const style = current.style;
              return (
                <Text
                  testID={key()}
                  style={{
                    color: style === "muted" ? colors.muted : colors.foreground,
                    fontSize: style === "heading" ? fontSize.lg : fontSize.base,
                    fontWeight: style === "heading" ? 600 : 400,
                    fontFamily: style === "code" ? font.mono : undefined,
                  }}
                >
                  {current.text}
                </Text>
              );
            }
            if (current.type === "list") {
              return (
                <View testID={key()} style={{ gap: 2 }}>
                  <Each of={current.items}>
                    {(entry) => (
                      <View style={{ flexDirection: "row", gap: space.base, paddingVertical: 3, borderBottomWidth: 1, borderColor: colors.border }}>
                        <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.base }}>{entry().label}</Text>
                        <If when={entry().detail}>
                          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{entry().detail}</Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              );
            }
            if (current.type === "table") {
              const cell = { flex: 1, minWidth: 80, paddingHorizontal: space.base, paddingVertical: 3 };
              return (
                <View testID={key()} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, overflow: "hidden" }}>
                  <View style={{ flexDirection: "row", backgroundColor: colors.surface }}>
                    <Each of={current.columns}>
                      {(column) => <Text class="truncate" style={{ ...cell, color: colors.muted, fontSize: fontSize.sm, fontWeight: 600 }}>{column()}</Text>}
                    </Each>
                  </View>
                  <Each of={current.rows}>
                    {(row) => (
                      <View style={{ flexDirection: "row", borderTopWidth: 1, borderColor: colors.border }}>
                        <Each of={row()}>
                          {(value) => <Text class="truncate" style={{ ...cell, color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono }}>{value()}</Text>}
                        </Each>
                      </View>
                    )}
                  </Each>
                </View>
              );
            }
            if (current.type === "input") {
              const name = current.name;
              return (
                <View style={{ gap: space.cozy }}>
                  <If when={current.label}>
                    <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{current.label}</Text>
                  </If>
                  <Input
                    testID={`${props.testID}-input-${name}`}
                    value={inputs()[name] ?? ""}
                    placeholder={current.placeholder}
                    autoCorrect={false}
                    autoCapitalize="none"
                    onChange={({ value }) => inputs.set({ ...inputs(), [name]: value })}
                    style={{ color: colors.foreground, fontSize: fontSize.base, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.base, paddingVertical: 4 }}
                  />
                </View>
              );
            }
            if (current.type === "button") {
              const button = current;
              return (
                <View style={{ flexDirection: "row" }}>
                  <Button
                    testID={`${props.testID}-button-${button.method}`}
                    label={button.label}
                    variant={button.primary ? "primary" : "secondary"}
                    disabled={busy()}
                    onPress={() => void run(button.method, buttonArgs(button, inputs(), props.path))}
                  />
                </View>
              );
            }
            return <ImageItem path={current.path} />;
          }}
        </Each>
        <If when={!view() && !failure()}>
          <WorkingDots testID={props.testID + "-loading"} />
        </If>
      </Scroll>
    </View>
  );
}
