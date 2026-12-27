// The file viewers: an image, a hex dump and a read-only table, each paging
// through the file on the daemon (src/blocks/fs.ts) so a large file costs
// only the page on screen. Each viewer labels its mode and range, as
// "table rows 1–200 · 12% of 7.5 MB", and offers Open With.

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import { Input } from "nsh/base";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { Button, Kbd, WorkingDots, colors, font, fontSize, layout, radius, space } from "../ui";
import { WorkspaceHost } from "outpost-native";
import { archiveChildren, fsArchiveExtract, fsArchiveList, fsArchiveRead, fsHex, fsImage, fsTable, formatBytes, type ArchiveEntry, type FileStat, type HexPage, type ImageView, type TablePage } from "./fs";
import { ANSI_OPENER, ARCHIVE_OPENER, extensionsOf, HEX_OPENER, IMAGE_OPENER, TABLE_OPENER } from "./openers";
import { createFileTree } from "../state/fileTree";
import { ExplorerBlock } from "../workspace/ExplorerBlock";
import { Menu } from "nsh/desktop";
import { parseAnsi, type AnsiLine, type AnsiStyle } from "./ansi";
import { decodeBase64 } from "../terminalOsc";

const HEX_PAGE = 4096;
const TABLE_PAGE = 200;

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/** The bar above a viewer: its mode and range, page buttons and Open With. */
function ViewerBar(props: {
  testID: string;
  mode: string;
  range: string;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onOpenWith?: () => void;
  children?: unknown;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        height: 28,
        flexDirection: "row",
        alignItems: "center",
        gap: space.snug,
        paddingHorizontal: space.comfy,
      }}
    >
      <Text testID={props.testID + "-range"} class="truncate" style={{ flex: 1, minWidth: 0, color: colors.muted, fontSize: fontSize.sm }}>
        {props.range}
      </Text>
      {props.children as never}
      <If when={props.onBack && (props.canBack || props.canForward)}>
        <IconButton testID={props.testID + "-back"} icon="chevron-left" label={t("ui.previousPage")} disabled={!props.canBack} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onBack} />
        <IconButton testID={props.testID + "-forward"} icon="chevron-right" label={t("ui.nextPage")} disabled={!props.canForward} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onForward} />
      </If>
      <If when={props.onOpenWith}>
        <IconButton testID={props.testID + "-open-with"} icon="files" label={`Shown as ${props.mode}. Open with…`} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onOpenWith} />
      </If>
    </View>
  );
}

function Failure(props: { testID: string; text: string }) {
  return (
    <View testID={props.testID} style={{ padding: space.page, gap: space.cozy }}>
      <Icon name="circle-alert" size={layout.icon} color={colors.destructive} />
      <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>{props.text}</Text>
    </View>
  );
}

function Loading(props: { testID: string }) {
  return (
    <View testID={props.testID} style={{ padding: space.page, alignItems: "flex-start" }}>
      <WorkingDots />
    </View>
  );
}

export function ImageViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void }) {
  const view = signal<ImageView | null>(null);
  const failure = signal("");
  const fit = signal(true);
  const box = signal({ width: 0, height: 0 });
  effect(() => {
    const path = props.path;
    const mime = props.stat.mime ?? "image/png";
    view.set(null);
    failure.set("");
    fsImage(path, mime).then((result) => view.set(result), (error) => failure.set(errorText(error)));
  });
  const natural = () => ({ width: view()?.width ?? 0, height: view()?.height ?? 0 });
  const shown = () => {
    const n = natural();
    if (!n.width || !n.height) return { width: Math.max(box().width - 40, 64), height: Math.max(box().height - 40, 64) };
    if (!fit()) return n;
    const scale = Math.min(1, (box().width - 40) / n.width, (box().height - 40) / n.height);
    return { width: Math.max(1, Math.round(n.width * scale)), height: Math.max(1, Math.round(n.height * scale)) };
  };
  const range = () => {
    const n = natural();
    const size = n.width && n.height ? `${n.width} × ${n.height} · ` : "";
    const format = (props.stat.mime ?? "image").replace("image/", "").replace("+xml", "").replace("x-icon", "ico").toUpperCase();
    return `${size}${formatBytes(props.stat.size)} · ${format}`;
  };
  return (
    <View testID="image-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar testID="image-viewer-bar" mode="image" range={range()} onOpenWith={props.onOpenWith}>
        <Button testID="image-viewer-fit" size="sm" variant="ghost" label={fit() ? "Actual size" : "Fit"} onPress={() => fit.set(!fit())} />
      </ViewerBar>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.accent }} onLayout={(e) => box.set({ width: e.bounds.size.width, height: e.bounds.size.height })}>
        <If when={!failure()} else={<Failure testID="image-viewer-error" text={failure()} />}>
          <If when={view()} else={<Loading testID="image-viewer-loading" />}>
            <Scroll horizontal style={{ flex: 1 }} contentStyle={{ minWidth: "100%", minHeight: "100%", alignItems: "center", justifyContent: "center", padding: 20 }}>
              <Image
                testID="image-viewer-image"
                src={view()!.uri}
                onError={() => failure.set("This image cannot be drawn: it may be cut short or damaged. Open With shows its bytes.")}
                accessibilityLabel={props.path}
                style={{ ...shown(), borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border }}
              />
            </Scroll>
          </If>
        </If>
      </View>
    </View>
  );
}

function hexOffset(offset: number): string {
  return offset.toString(16).padStart(8, "0");
}

export function HexViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void }) {
  const offset = signal(0);
  const page = signal<HexPage | null>(null);
  const failure = signal("");
  const jump = signal("");
  effect(() => {
    const path = props.path;
    const at = offset();
    failure.set("");
    fsHex(path, at, HEX_PAGE).then((result) => page.set(result), (error) => failure.set(errorText(error)));
  });
  const size = () => page()?.size ?? props.stat.size;
  const range = () => {
    const p = page();
    if (!p) return formatBytes(props.stat.size);
    if (p.size === 0) return "empty file";
    const end = Math.min(p.offset + HEX_PAGE, p.size) - 1;
    return `0x${hexOffset(p.offset)}–0x${hexOffset(end)} of ${p.size} bytes (${formatBytes(p.size)})`;
  };
  const goTo = () => {
    const text = jump().trim().toLowerCase();
    const value = text.startsWith("0x") ? parseInt(text.slice(2), 16) : parseInt(text, 10);
    if (!Number.isFinite(value) || value < 0) return;
    offset.set(Math.floor(Math.min(value, Math.max(0, size() - 1)) / HEX_PAGE) * HEX_PAGE);
  };
  const mono = { fontFamily: font.mono, fontSize: fontSize.sm, lineHeight: 19 };
  return (
    <View testID="hex-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar
        testID="hex-viewer-bar"
        mode="hex"
        range={range()}
        canBack={offset() > 0}
        canForward={offset() + HEX_PAGE < size()}
        onBack={() => offset.set(Math.max(0, offset() - HEX_PAGE))}
        onForward={() => offset.set(offset() + HEX_PAGE)}
        onOpenWith={props.onOpenWith}
      >
        <Input
          testID="hex-viewer-goto"
          value={jump()}
          placeholder="Go to offset"
          autoCorrect={false}
          autoCapitalize="none"
          onChange={({ value }) => jump.set(value)}
          onSubmit={goTo}
          style={{ width: 120, color: colors.foreground, fontSize: fontSize.sm, backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.cozy, paddingVertical: 2 }}
        />
      </ViewerBar>
      <If when={!failure()} else={<Failure testID="hex-viewer-error" text={failure()} />}>
        <If when={page()} else={<Loading testID="hex-viewer-loading" />}>
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingVertical: space.cozy, paddingHorizontal: space.comfy }}>
            <Each of={page()!.lines} key={(line) => String(line.offset)}>
              {(line) => (
                <View testID={"hex-line-" + line().offset} style={{ flexDirection: "row", gap: space.group }}>
                  <Text style={{ ...mono, color: colors.subtle }}>{hexOffset(line().offset)}</Text>
                  <Text style={{ ...mono, color: colors.codeText, width: 400 }}>{line().hex}</Text>
                  <Text style={{ ...mono, color: colors.muted }}>{line().ascii}</Text>
                </View>
              )}
            </Each>
          </Scroll>
        </If>
      </If>
    </View>
  );
}

/** The delimiter a file's extension names. */
export function tableDelimiter(path: string): string {
  const ext = extensionsOf(path)[0] ?? "";
  if (ext === "tsv" || ext === "tab") return "tab";
  if (ext === "psv") return "|";
  return ",";
}

export function TableViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void }) {
  const starts = signal<number[]>([0]);
  const page = signal<TablePage | null>(null);
  const header = signal<string[] | null>(null);
  const firstRow = signal(1);
  const failure = signal("");
  effect(() => {
    const path = props.path;
    const stack = starts();
    const at = stack[stack.length - 1] ?? 0;
    failure.set("");
    fsTable(path, at, TABLE_PAGE + (at === 0 ? 1 : 0), tableDelimiter(path)).then((result) => {
      if (at === 0) {
        header.set(result.rows[0] ?? []);
        page.set({ ...result, rows: result.rows.slice(1) });
      } else {
        page.set(result);
      }
    }, (error) => failure.set(errorText(error)));
  });
  const columns = () => Math.max(header()?.length ?? 0, ...(page()?.rows ?? []).map((row) => row.length));
  const range = () => {
    const p = page();
    if (!p) return formatBytes(props.stat.size);
    if (p.rows.length === 0) return `no rows · ${formatBytes(p.size)}`;
    const first = firstRow();
    const last = first + p.rows.length - 1;
    const percent = p.size ? Math.round((p.next / p.size) * 100) : 100;
    return `rows ${first}–${last}${p.eof ? ` of ${last}` : ""} · ${columns()} columns · ${percent}% of ${formatBytes(p.size)}`;
  };
  const forward = () => {
    const p = page();
    if (!p || p.eof) return;
    firstRow.set(firstRow() + p.rows.length);
    starts.set([...starts(), p.next]);
  };
  const back = () => {
    const stack = starts();
    if (stack.length < 2) return;
    firstRow.set(Math.max(1, firstRow() - TABLE_PAGE));
    starts.set(stack.slice(0, -1));
  };
  const cell = { width: 160, paddingHorizontal: space.base, paddingVertical: space.snug, borderRightWidth: 1, borderColor: colors.border };
  return (
    <View testID="table-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar
        testID="table-viewer-bar"
        mode="table"
        range={range()}
        canBack={starts().length > 1}
        canForward={!!page() && !page()!.eof}
        onBack={back}
        onForward={forward}
        onOpenWith={props.onOpenWith}
      />
      <If when={!failure()} else={<Failure testID="table-viewer-error" text={failure()} />}>
        <If when={page()} else={<Loading testID="table-viewer-loading" />}>
          <Scroll horizontal style={{ flex: 1, minHeight: 0 }}>
            <View style={{ flexDirection: "column", minHeight: 0 }}>
              <View testID="table-header" style={{ flexDirection: "row", backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
                <Text style={{ ...cell, width: 56, color: colors.subtle, fontSize: fontSize.label, textAlign: "right" }}>#</Text>
                <Each of={Array.from({ length: columns() }, (_, i) => i)} key={(i) => String(i)}>
                  {(i) => (
                    <Text class="truncate" style={{ ...cell, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
                      {header()?.[i()] ?? ""}
                    </Text>
                  )}
                </Each>
              </View>
              <Scroll style={{ flex: 1, minHeight: 0 }}>
                <Each of={page()!.rows.map((row, index) => ({ row, index }))} key={(item) => String(firstRow() + item.index)}>
                  {(item) => (
                    <View testID={"table-row-" + (firstRow() + item().index)} style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border }}>
                      <Text style={{ ...cell, width: 56, color: colors.subtle, fontSize: fontSize.label, textAlign: "right" }}>{String(firstRow() + item().index)}</Text>
                      <Each of={Array.from({ length: columns() }, (_, i) => i)} key={(i) => String(i)}>
                        {(i) => (
                          <Text class="truncate" style={{ ...cell, color: colors.codeText, fontFamily: font.mono, fontSize: fontSize.sm }}>
                            {item().row[i()] ?? ""}
                          </Text>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </Scroll>
            </View>
          </Scroll>
        </If>
      </If>
    </View>
  );
}

const ANSI_PAGE = 256 * 1024;

/** Terminal output saved to a file, with its colors drawn, a page at a time. */
export function AnsiViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void }) {
  const page = signal<{ offset: number; next: number; lines: AnsiLine[] } | null>(null);
  const failure = signal("");
  // The style in effect where each page starts, so colors carry across pages.
  const starts = new Map<number, AnsiStyle>([[0, {}]]);
  const history = signal<number[]>([]);
  async function load(offset: number) {
    failure.set("");
    try {
      const raw = JSON.parse(await WorkspaceHost.fsReadRange(props.path, offset, ANSI_PAGE)) as { data: string; size: number; eof: boolean };
      let bytes = raw.data ? decodeBase64(raw.data) ?? new Uint8Array() : new Uint8Array();
      // End the page after its last full line, so a line is never cut in two.
      if (!raw.eof) {
        const newline = bytes.lastIndexOf(10);
        if (newline > 0) bytes = bytes.slice(0, newline + 1);
      }
      const parsed = parseAnsi(new TextDecoder().decode(bytes), starts.get(offset) ?? {});
      const next = offset + bytes.length;
      if (!raw.eof) starts.set(next, parsed.style);
      page.set({ offset, next: raw.eof ? -1 : next, lines: parsed.lines });
    } catch (error) {
      failure.set(errorText(error));
    }
  }
  effect(() => {
    void props.path;
    history.set([]);
    void load(0);
  });
  const range = () => {
    const current = page();
    if (!current) return formatBytes(props.stat.size);
    const end = current.next < 0 ? props.stat.size : current.next;
    return `${current.lines.length} lines · ${formatBytes(current.offset)}–${formatBytes(end)} of ${formatBytes(props.stat.size)}`;
  };
  return (
    <View testID="ansi-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar
        testID="ansi-viewer-bar"
        mode="colors"
        range={range()}
        canBack={history().length > 0}
        canForward={(page()?.next ?? -1) >= 0}
        onBack={() => {
          const previous = history();
          const offset = previous[previous.length - 1] ?? 0;
          history.set(previous.slice(0, -1));
          void load(offset);
        }}
        onForward={() => {
          const current = page();
          if (!current || current.next < 0) return;
          history.set([...history(), current.offset]);
          void load(current.next);
        }}
        onOpenWith={props.onOpenWith}
      />
      <If when={!failure()} else={<Failure testID="ansi-viewer-error" text={failure()} />}>
        <If when={page()} else={<Loading testID="ansi-viewer-loading" />}>
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingVertical: space.cozy, paddingHorizontal: space.comfy }}>
            <Each of={page()!.lines}>
              {(line, index) => (
                <Text testID={`ansi-line-${index()}`} style={{ fontFamily: font.mono, fontSize: fontSize.sm, color: colors.foreground, minHeight: 18 }}>
                  <Each of={line()}>
                    {(span) => {
                      const s = span();
                      const fg = s.inverse ? s.bg ?? colors.background : s.fg;
                      const bg = s.inverse ? s.fg ?? colors.foreground : s.bg;
                      return (
                        <Text
                          style={{
                            ...(fg ? { color: fg } : {}),
                            ...(bg ? { backgroundColor: bg } : {}),
                            fontWeight: s.bold ? 700 : 400,
                            fontStyle: s.italic ? "italic" : "normal",
                            textDecorationLine: s.underline ? "underline" : "none",
                            opacity: s.dim ? 0.6 : 1,
                          }}
                        >
                          {s.text}
                        </Text>
                      );
                    }}
                  </Each>
                </Text>
              )}
            </Each>
          </Scroll>
        </If>
      </If>
    </View>
  );
}

/** What the archive viewer asks of the editor around it. */
export type ArchiveActions = {
  /** Shows a member's text in a read-only tab. */
  showText: (title: string, text: string) => void;
  /** A member was copied into the workspace. */
  extracted: (path: string) => void;
  onError: (failure: unknown) => void;
};

/** A zip or tar file browsed as a folder: its members in a tree, a click shows
 * a text member, and Extract copies one next to the archive. */
export function ArchiveViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void; actions?: ArchiveActions }) {
  const listing = signal<{ entries: ArchiveEntry[]; truncated: boolean } | null>(null);
  const failure = signal("");
  const archiveName = props.path.split("/").pop() ?? props.path;
  const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  // Declared before the tree, whose first listing calls load() at once.
  let loading: Promise<{ entries: ArchiveEntry[]; truncated: boolean }> | null = null;
  const tree = createFileTree({
    list: async (folder) => archiveChildren((listing() ?? (await load()))!.entries, folder),
    view: () => ({ showHidden: true, showIgnored: true, foldersFirst: true, patterns: [] }),
    hidden: () => false,
    root: "",
    onError: (error) => failure.set(errorText(error)),
  });
  function load() {
    loading ??= fsArchiveList(props.path).then((value) => {
      listing.set(value);
      return value;
    });
    return loading;
  }
  void load().catch((error) => failure.set(errorText(error)));
  async function preview(member: string) {
    const entry = listing()?.entries.find((item) => item.path === member);
    const page = await fsArchiveRead(props.path, member, 0, 1024 * 1024);
    if (page.bytes.includes(0)) {
      props.actions?.onError(new Error(`${member} is not text: Extract it to open it`));
      return;
    }
    const text = new TextDecoder().decode(page.bytes);
    props.actions?.showText(`${member.split("/").pop()} · ${archiveName}`, page.eof ? text : `${text}\n… (${formatBytes(entry?.size ?? page.size)} in all)`);
  }
  async function extract(member: string) {
    const name = member.split("/").pop() ?? member;
    const folder = folderOf(props.path);
    const dest = folder ? `${folder}/${name}` : name;
    await fsArchiveExtract(props.path, member, dest);
    props.actions?.extracted(dest);
  }
  const range = () => {
    const value = listing();
    if (!value) return formatBytes(props.stat.size);
    const files = value.entries.filter((entry) => entry.kind === "file");
    const total = files.reduce((sum, entry) => sum + entry.size, 0);
    return `${files.length} files · ${formatBytes(total)} unpacked · ${formatBytes(props.stat.size)} on disk${value.truncated ? " · first 10,000 only" : ""}`;
  };
  return (
    <View testID="archive-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar testID="archive-viewer-bar" mode="archive" range={range()} onOpenWith={props.onOpenWith} />
      <If when={!failure()} else={<Failure testID="archive-viewer-error" text={failure()} />}>
        <If when={listing()} else={<Loading testID="archive-viewer-loading" />}>
          <ExplorerBlock
            id="archive"
            tree={tree}
            workspaceName={archiveName}
            activePath={() => null}
            gitStatus={() => null}
            onOpen={(member) => { void preview(member).catch((error) => props.actions?.onError(error)); }}
            onEntryMenu={(member, folder, at) => {
              if (folder) return;
              void Menu.popup([
                { label: "Show", onSelect: () => { void preview(member).catch((error) => props.actions?.onError(error)); } },
                { label: "Extract next to the archive", onSelect: () => { void extract(member).catch((error) => props.actions?.onError(error)); } },
              ], at);
            }}
            onError={(error) => props.actions?.onError(error)}
          />
        </If>
      </If>
    </View>
  );
}

/** A symlink whose target is missing: say where it points instead of failing. */
export function BrokenLinkView(props: { path: string; stat: FileStat }) {
  return (
    <View testID="broken-link-view" style={{ padding: space.page, gap: space.cozy }}>
      <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>Broken link</Text>
      <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{`${props.path} points to ${props.stat.symlink_target ?? "a missing file"}, which does not exist.`}</Text>
    </View>
  );
}

/** The viewer an opener names. */
export function FileViewer(props: { opener: string; path: string; stat: FileStat; onOpenWith?: () => void; archive?: ArchiveActions }) {
  return (
    <View testID="file-viewer" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <If when={props.stat.kind !== "broken_link"} else={<BrokenLinkView path={props.path} stat={props.stat} />}>
        <If when={props.opener === IMAGE_OPENER}>
          <ImageViewer path={props.path} stat={props.stat} onOpenWith={props.onOpenWith} />
        </If>
        <If when={props.opener === TABLE_OPENER}>
          <TableViewer path={props.path} stat={props.stat} onOpenWith={props.onOpenWith} />
        </If>
        <If when={props.opener === ARCHIVE_OPENER}>
          <ArchiveViewer path={props.path} stat={props.stat} onOpenWith={props.onOpenWith} actions={props.archive} />
        </If>
        <If when={props.opener === ANSI_OPENER}>
          <AnsiViewer path={props.path} stat={props.stat} onOpenWith={props.onOpenWith} />
        </If>
        <If when={props.opener === HEX_OPENER}>
          <HexViewer path={props.path} stat={props.stat} onOpenWith={props.onOpenWith} />
        </If>
      </If>
    </View>
  );
}
