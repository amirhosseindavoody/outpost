// The dialog that opens a folder as a workspace, or a file in the one on
// screen: first the machine, then a path on it, with what is there to pick from. What a folder holds is
// asked from the machine's daemon, which needs no open workspace for it.
import { effect, keymap, Overlay, Scroll, signal, Text, untracked, View } from "nsh";
import { Button as PlainButton, Input } from "nsh/base";
import { WindowHost } from "outpost-native";
import { FileIcon } from "../fileIcons";
import { Icon, IconButton, type IconName } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../theme";
import { Button, Kbd, PanelFrame, PanelRow, Scrim, WorkingDots } from "../ui";
import { px } from "../uiScale";
import { canceledConnection } from "../workspace/SshQuestion";
import { folderRows, joinPath, machineRows, restarted, shortPath, splitPath, startFolder, type FolderRow, type Listing } from "./folderRows";
import { machineLabel } from "./machines";
import type { DaemonUpgrade } from "./workspaces";

export const machineIcon = (machine: string): IconName =>
  machine === "" ? "laptop" : machine.startsWith("container:") ? "package" : machine.startsWith("wsl:") ? "terminal" : "server";

const rowKey = (row: FolderRow): string => {
  switch (row.kind) {
    case "recent": return `recent-${row.target}`;
    case "target": return "target";
    case "open": return "open";
    case "up": return "up";
    case "folder": return `folder-${row.name}`;
    case "file": return `file-${row.name}`;
    case "machine": return `machine-${row.machine || "here"}`;
    case "connect": return "connect";
  }
};

export function FolderPicker(props: {
  /** The machine to begin with, or null to choose one. */
  machine: string | null;
  /** The machines of the window, this computer first. */
  machines: string[];
  recent: string[];
  /** The workspace on screen, which needs no opening. */
  current: string | null;
  /** Whether folders on other machines may be opened (`modules.ssh`). */
  remote: boolean;
  /** The machine answered: the window keeps it. */
  onReached: (machine: string) => void;
  /** The folder to begin in, where it isn't the one beside the workspace. */
  at?: string;
  onOpen: (target: string) => void;
  /** Opens a file of the machine `filesOn`; files of others are not listed. */
  onOpenFile: (path: string) => void;
  filesOn: string | null;
  onClose: () => void;
}) {
  const machine = signal(props.machine);
  const startOn = (on: string | null) => (on === null ? "" : startFolder(on, props.current, props.recent));
  const text = signal(props.at ? joinPath(props.at, "") : startOn(props.machine));
  const selected = signal(0);
  const listing = signal<Listing | null>(null);
  const pending = signal(false);
  const failure = signal("");
  const upgrade = signal<DaemonUpgrade | null>(null);
  const known = signal<string[]>([]);
  /** What the folders of this visit held, so that the way back shows at once. */
  const seen = new Map<string, Listing>();
  let reached: string | null = null;
  let asked = 0;
  let input: { focus(): void } | null = null;

  void Promise.all([props.remote ? WindowHost.knownHosts?.() ?? [] : [], WindowHost.wslDistributions?.() ?? []])
    .then(([hosts, distributions]) => known.set([...distributions.map((name) => `wsl:${name}`), ...hosts]))
    .catch(() => undefined);

  const rows = (): FolderRow[] => {
    const on = machine();
    return on === null
      ? machineRows({ text: text(), machines: props.machines, known: known() }).filter((row) => row.kind !== "connect" || props.remote || row.machine.startsWith("wsl:"))
      : upgrade() ? [] : folderRows({ machine: on, text: text(), listing: listing(), fresh: text() === startOn(on), recent: props.recent, open: props.current === null ? [] : [props.current] });
  };
  const firstFolder = () => rows().findIndex((row) => row.kind !== "recent");

  async function look(on: string, folder: string, approve = false) {
    const key = `${on}\n${folder}`;
    const turn = ++asked;
    const before = seen.get(key);
    listing.set(before ?? null);
    failure.set("");
    upgrade.set(null);
    pending.set(!before);
    try {
      const answer: Listing | { upgrade: DaemonUpgrade } = JSON.parse(await WindowHost.browse(on, folder, on === props.filesOn, approve));
      if (turn !== asked) return;
      if ("upgrade" in answer) {
        upgrade.set(answer.upgrade);
        return;
      }
      seen.set(key, answer);
      listing.set(answer);
      if (reached !== on) props.onReached(on);
      reached = on;
    } catch (error) {
      if (turn !== asked) return;
      listing.set(null);
      if (canceledConnection(error)) choose(null);
      // The folder of last time is gone.
      else if (reached !== on && untracked(text) === startOn(on) && folder !== "~/") text.set("~/");
      else failure.set(error instanceof Error ? error.message : String(error));
    } finally {
      if (turn === asked) pending.set(false);
    }
  }

  const folder = () => splitPath(text()).folder;
  let looked = "";
  effect(() => {
    const on = machine();
    const next = on === null ? "" : `${on}\n${folder()}`;
    if (next === looked) return;
    looked = next;
    if (on !== null) untracked(() => { void look(on, folder()); });
  });
  effect(() => {
    text();
    selected.set(0);
  });

  /** A press on a row or on the machine leaves the keyboard with the path. */
  const keepFocus = () => setTimeout(() => input?.focus(), 0);

  function choose(next: string | null) {
    asked++;
    pending.set(false);
    upgrade.set(null);
    failure.set("");
    listing.set(null);
    machine.set(next);
    text.set(startOn(next));
    keepFocus();
  }

  function enter(path: string) {
    const short = shortPath(path, listing()?.home);
    text.set(short.endsWith("/") ? short : `${short}/`);
    keepFocus();
  }

  function run(row: FolderRow | undefined) {
    if (!row) return;
    switch (row.kind) {
      case "machine":
      case "connect": return choose(row.machine);
      case "up":
      case "folder": return enter(row.path);
      case "file": return props.onOpenFile(row.path);
      default: return props.onOpen(row.target);
    }
  }

  /** Opens the folder of a row, and doesn't go into it. */
  function openFolder(row: FolderRow | undefined) {
    if (row?.kind === "folder" || row?.kind === "up") props.onOpen(machine() ? `${machine()}:${row.path}` : row.path);
    else run(row);
  }

  function move(step: number) {
    const last = rows().length - 1;
    selected.set(Math.max(0, Math.min(last, selected() + step)));
  }

  keymap.bind({
    up: () => move(-1), down: () => move(1),
    "mod+enter": () => openFolder(rows()[selected()]),
    escape: props.onClose,
  }, { when: "always", overFocused: true });

  const looks = (row: FolderRow): { icon: IconName; label: string; detail: string } => {
    switch (row.kind) {
      case "recent": return { icon: "history", label: row.name, detail: shortPath(row.path, listing()?.home) };
      case "open": return { icon: "folder-open", label: t("folders.open", { path: shortPath(row.path, listing()?.home) }), detail: "" };
      case "up": return { icon: "arrow-up", label: "..", detail: t("folders.up") };
      case "folder": return { icon: row.repository ? "git-branch" : "folder", label: row.name, detail: "" };
      case "file": return { icon: "file-text", label: row.name, detail: "" };
      case "machine": return { icon: machineIcon(row.machine), label: row.label, detail: "" };
      case "connect": return { icon: "plus", label: t("folders.connect", { name: machineLabel(row.machine) }), detail: "" };
      case "target": return { icon: "folder-open", label: t("folders.open", { path: row.target }), detail: "" };
    }
  };

  const heading = (row: FolderRow, index: number): string =>
    row.kind === "recent" ? (index === 0 ? t("folders.recent") : "")
      : machine() !== null && index > 0 && index === firstFolder() ? t("folders.inside", { path: shortPath(listing()?.path ?? "", listing()?.home) })
        : "";

  return (
    <Overlay onCancel={props.onClose} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", paddingTop: px(68), paddingHorizontal: space.group }}>
      <Scrim testID="folder-picker-backdrop" onPress={props.onClose} />
      <PanelFrame testID="folder-picker" width={layout.paletteWidth} maxWidth="100%" maxHeight={px(440)}>
        <View style={{ flexDirection: "row", alignItems: "center", height: px(44), paddingHorizontal: space.section, gap: space.base, borderBottomWidth: 1, borderColor: colors.border }}>
          <If when={machine() !== null} else={<Icon name="server" size={layout.icon} color={colors.muted} />}>
            <PlainButton testID="folder-picker-machine" accessibilityLabel={`${machineLabel(machine() ?? "")}. ${t("folders.changeMachine")}`} tooltip={t("folders.changeMachine")}
              onPress={() => choose(null)} hoverStyle={{ backgroundColor: colors.accent }}
              style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.controlSm, maxWidth: px(200), paddingHorizontal: space.cozy, borderRadius: radius.base, backgroundColor: colors.selected }}>
              <Icon name={machineIcon(machine() ?? "")} size={layout.iconXs} color={colors.muted} />
              <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{machineLabel(machine() ?? "")}</Text>
            </PlainButton>
          </If>
          <Input testID="folder-picker-input" autoFocus value={text()} placeholder={t(machine() === null ? "folders.choose" : "folders.path")}
            accessibilityLabel={t(machine() === null ? "folders.choose" : "folders.path")}
            autoCorrect={false} autoCapitalize="none" submitBehavior="submit" ref={(node) => { input = node; }}
            onChange={({ value }) => text.set(machine() === null ? value : restarted(value))}
            onSubmit={() => run(rows()[selected()])}
            style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.base, backgroundColor: "transparent", borderWidth: 0, paddingHorizontal: 0, paddingVertical: space.snug }} />
          <IconButton testID="folder-picker-close" icon="x" label={t("ui.close")} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
        </View>
        <If when={rows().length > 0}>
          <Scroll style={{ maxHeight: px(360), minHeight: 0 }}>
            <View style={{ padding: space.cozy, gap: px(1) }}>
              <Each of={rows()} key={rowKey}>
                {(row, index) => {
                  const shown = () => looks(row());
                  const isSelected = () => selected() === index();
                  return (
                    <View>
                      <If when={heading(row(), index())}>
                        <Text class="truncate" style={{ color: colors.subtle, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.base, paddingTop: index() === 0 ? space.tight : space.base, paddingBottom: space.tight }}>{heading(row(), index())}</Text>
                      </If>
                      <PanelRow testID={"folder-picker-" + rowKey(row())} minHeight={px(28)} selected={isSelected()} onPress={() => run(row())}>
                        <If when={row().kind === "file"} else={<Icon name={shown().icon} size={layout.iconSm} color={isSelected() ? colors.foreground : colors.muted} />}>
                          <FileIcon name={shown().label} kind="file" size={layout.iconSm} />
                        </If>
                        <Text class="truncate" style={{ flexShrink: 1, color: colors.foreground, fontSize: fontSize.base, fontWeight: isSelected() ? 500 : 400 }}>{shown().label}</Text>
                        <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.subtle, fontSize: fontSize.sm }}>{shown().detail}</Text>
                        <If when={isSelected()}>
                          <Kbd keys={row().kind === "folder" || row().kind === "up" ? "→" : "↵"} highlighted />
                        </If>
                      </PanelRow>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </If>
        <If when={upgrade()}>
          <View testID="folder-picker-upgrade" style={{ padding: space.section, gap: space.base }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.base }}>{t("folders.replace", { name: machineLabel(machine() ?? ""), version: upgrade()!.version || "?" })}</Text>
            <View style={{ flexDirection: "row" }}>
              <Button testID="folder-picker-replace" size="sm" variant="primary" label={t("bar.replaceAndConnect")} onPress={() => { void look(machine() ?? "", folder(), true); }} />
            </View>
          </View>
        </If>
        <If when={!upgrade() && (pending() || failure() || rows().length === 0 || listing()?.truncated)}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, minHeight: px(34), paddingHorizontal: space.section, paddingVertical: space.cozy }}>
            <If when={pending()}><WorkingDots /></If>
            <Text testID="folder-picker-status" style={{ flex: 1, color: failure() ? colors.destructive : colors.muted, fontSize: fontSize.sm }}>
              {failure() || (pending() ? (reached === machine() ? "" : t("folders.connecting", { name: machineLabel(machine() ?? "") }))
                : rows().length === 0 ? t("folders.none") : t("folders.more"))}
            </Text>
          </View>
        </If>
      </PanelFrame>
    </Overlay>
  );
}
