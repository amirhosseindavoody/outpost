// The saved workspaces as a loaded workspace shows them: the list in the
// sidebar, the one in the project menu, the form that edits an entry and the
// dialog that opens a folder.
import { Scroll, signal, Text, View, type Signal } from "nsh";
import { AlertDialog, Button } from "nsh/base";
import { workspaceRootName } from "../agentWork";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { formatWorkspaceTarget, normalizeTargetString, type NamedWorkspace } from "../session";
import { colors, fontSize, layout, radius, space, styles } from "../theme";
import { px } from "../uiScale";
import { WorkspaceForm } from "../workspace/WorkspaceForm";
import { WorkspaceList } from "../workspace/WorkspaceList";
import { FolderPicker } from "./FolderPicker";
import { groupByMachine, machineLabel, machineOf, machinesOf, splitTarget } from "./machines";
import type { Workspaces } from "./workspaces";

export function createSavedWorkspaces(deps: {
  loaded: Workspaces;
  shown: () => boolean;
  menuOpen: Signal<boolean>;
  isActive: (item: NamedWorkspace) => boolean;
  disabled: () => boolean;
  /** The workspace itself. */
  target: () => string | null;
  /** Whether other machines may be used (`modules.ssh`). */
  remote: () => boolean;
  /** Shows a workspace. "asks" is a question first, such as whether to replace a daemon. */
  open: (item: NamedWorkspace) => Promise<"shown" | "asks" | "failed">;
  /** Opens a file of this machine, in the workspace or outside of it. */
  openFile: (path: string) => void;
  onEdit: () => void;
  onPick: () => void;
  setError: (message: string) => void;
  onError: (failure: unknown) => void;
}) {
  const { loaded, isActive } = deps;
  const { saved } = loaded;
  const name = signal("");
  const target = signal("");
  /** The entry in the form. */
  const editing = signal<NamedWorkspace | null>(null);

  const listed = (at: string) => saved().find((entry) => normalizeTargetString(entry.target) === normalizeTargetString(at));
  const groups = () => groupByMachine(loaded.machines(), saved()).filter((group) => group.machine || group.items.length);

  function edit(item: NamedWorkspace) {
    name.set(item.name);
    target.set(item.target);
    editing.set(item);
    deps.onEdit();
  }

  function remove(item: NamedWorkspace) {
    if (isActive(item)) return;
    saved.set(saved().filter((other) => other !== item));
    void loaded.forget(item.target).catch(deps.onError);
    if (editing() === item) editing.set(null);
  }

  function save() {
    const previous = editing();
    if (!previous) return;
    const updated: NamedWorkspace = { name: name().trim(), target: target().trim() };
    if (!updated.name || !updated.target) return deps.setError(t("error.workspaceNameTarget"));
    const same = listed(updated.target);
    if (same && same !== previous) return deps.setError(t("error.workspaceExists"));
    const onScreen = isActive(previous);
    deps.setError("");
    saved.set(saved().map((entry) => (entry === previous ? updated : entry)));
    editing.set(null);
    if (same) return;
    if (onScreen) void deps.open(updated).then((shows) => (shows === "shown" ? loaded.forget(previous.target) : undefined)).catch(deps.onError);
    else void loaded.forget(previous.target).catch(deps.onError);
  }

  /** Asks for a folder to open: on `machine`, or first for the machine. With `files`, a file of this machine will do, and `at` is the folder to begin in. */
  function pickFolder(machine: string | null, files = false, at?: string) {
    deps.menuOpen.set(false);
    deps.onPick();
    loaded.picker.set({ machine, files, at });
  }

  /** Opens a picked folder. It joins the list, and leaves it again when it can't be opened. */
  async function openPicked(picked: string) {
    loaded.picker.set(null);
    const known = listed(picked);
    const item = known ?? { name: workspaceRootName(splitTarget(picked).path), target: picked };
    if (!known) saved.set([...saved(), item]);
    const shows = await deps.open(item);
    if (shows === "shown") {
      await loaded.addMachine(machineOf(picked));
      await loaded.saveList();
    } else if (!known && shows === "failed") {
      saved.set(saved().filter((entry) => entry !== item));
    }
  }

  async function removeMachine(machine: string) {
    const count = saved().filter((entry) => machineOf(entry.target) === machine).length;
    if (count) {
      const result = await AlertDialog.show({
        title: t("machines.removeTitle", { name: machineLabel(machine) }),
        description: t("machines.removeText", { count }),
        actions: [
          { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
          { id: "confirm", label: t("dialog.remove"), role: "destructive" },
        ],
      });
      if (result.action !== "confirm") return;
    }
    await loaded.removeMachine(machine);
  }

  const open = (item: NamedWorkspace) => { void deps.open(item).catch(deps.onError); };
  const form = () => <WorkspaceForm name={name} target={target} inputStyle={styles.compactInput} onSave={save} onCancel={() => editing.set(null)} />;

  return {
    editing,
    groups,
    pickFolder,

    /** Puts a workspace on the list, unless it is there. */
    async remember(item: NamedWorkspace) {
      if (!listed(item.target)) saved.set([...saved(), item]);
      await loaded.saveList();
    },

    /** The list as a view of the sidebar. */
    view: () => (
      <WorkspaceList groups={groups()} isActive={isActive} disabled={deps.disabled()} opening={loaded.opening()} connection={loaded.connection} activity={loaded.roster.activity}
        onOpen={open} onAdd={(machine) => pickFolder(machine)} onEdit={edit} onRemove={remove}
        onRemoveMachine={(machine) => { void removeMachine(machine).catch(deps.onError); }} onError={deps.onError}
        form={<If when={editing() && !deps.menuOpen()}>{form()}</If>} />
    ),

    /** The list in the project menu. */
    menu: () => (
      <View style={{ flexShrink: 1, minHeight: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.snug, paddingBottom: space.cozy, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.muted, flex: 1, fontSize: fontSize.label, fontWeight: 600 }}>{t("workspaces.title")}</Text>
          <IconButton testID="workspace-add" icon="plus" label={t("workspaces.add")} size={layout.controlXs} iconSize={layout.iconXs} onPress={() => pickFolder(null)} />
        </View>
        <Scroll style={{ maxHeight: px(168), minHeight: 0 }}>
          <View style={{ paddingVertical: space.snug, gap: space.tight }}>
            <Each of={saved()} key={(item) => item.target}>
              {(item) => {
                const active = () => isActive(item());
                return (
                  <View class="group" style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.base, backgroundColor: active() ? colors.selected : "transparent" }}>
                    <Button testID={"workspace-select-" + item().name} selected={active()} disabled={deps.disabled()} onPress={() => open(item())}
                      hoverStyle={{ backgroundColor: colors.accent }} style={{ paddingHorizontal: space.cozy, paddingVertical: space.cozy, flex: 1, minWidth: 0 }}>
                      <Text class="truncate" style={{ color: active() ? colors.foreground : colors.muted, fontSize: fontSize.sm, fontWeight: active() ? 600 : 400 }}>{item().name}</Text>
                      <Text class="truncate" style={{ color: colors.subtle, fontSize: fontSize.label }}>{formatWorkspaceTarget(item().target)}</Text>
                    </Button>
                    <IconButton testID={"workspace-edit-" + item().name} onRowHover icon="pencil" label={t("workspaces.edit", { name: item().name })}
                      size={layout.controlXs} iconSize={layout.iconXs} onPress={() => edit(item())} />
                    <If when={!active()}>
                      <IconButton testID={"workspace-remove-" + item().name} onRowHover icon="x" label={t("workspaces.remove", { name: item().name })}
                        size={layout.controlXs} iconSize={layout.iconXs} onPress={() => remove(item())} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>
    ),

    menuForm: () => <If when={editing()}>{form()}</If>,

    picker: () => (
      <If when={deps.shown() && loaded.picker()}>
        <FolderPicker machine={loaded.picker()!.machine} at={loaded.picker()!.at} recent={loaded.recent()} current={deps.target()} remote={deps.remote()}
          machines={machinesOf(loaded.machines(), saved()).filter((machine) => deps.remote() || !machine || machine.startsWith("wsl:"))}
          onReached={(machine) => { void loaded.addMachine(machine).catch(() => {}); }}
          onOpen={(picked) => { void openPicked(picked).catch(deps.onError); }}
          filesOn={loaded.picker()!.files ? machineOf(deps.target() ?? "") : null}
          onOpenFile={(path) => { loaded.picker.set(null); deps.openFile(path); }}
          onClose={() => loaded.picker.set(null)} />
      </If>
    ),
  };
}
