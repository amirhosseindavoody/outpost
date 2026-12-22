// Settings ▸ Extensions: install an extension from a Git URL, remove one that
// was installed that way, and fill in an extension's own settings.
import { signal, Text, View } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { isGitUrl, type ExtensionEntry, type ExtensionSettingSpec } from "../extensions";
import { extensionInstallAvailable, extensionSettings, installExtension, saveExtensionSettings, settingsChanges, uninstallExtension } from "../state/extensionInstall";
import { colors, fontSize, radius, space } from "../theme";
import { Switch as UiSwitch } from "../ui";

const button = { paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base };
const inputStyle = {
  color: colors.foreground,
  fontSize: fontSize.sm,
  paddingHorizontal: space.base,
  paddingVertical: space.cozy,
  backgroundColor: colors.background,
  borderRadius: radius.base,
  borderWidth: 1,
  borderColor: colors.border,
};

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/** The Install from Git card. `host` names where the daemon runs, for the question. */
export function ExtensionInstallCard(props: {
  host: string;
  disabled: boolean;
  onInstalled: (entries: ExtensionEntry[]) => void;
}) {
  const url = signal("");
  const gitRef = signal("");
  const busy = signal(false);
  const note = signal("");
  async function install() {
    const target = url().trim();
    if (!isGitUrl(target)) {
      note.set("Use an https or ssh Git URL, such as https://github.com/you/tool.git.");
      return;
    }
    const answer = await AlertDialog.show({
      title: "Install this extension?",
      description: `${target} will be copied to ${props.host}, and its commands and blocks will run there in every workspace where it is on. Install only extensions you trust.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "install", label: "Install" },
      ],
    });
    if (answer.action !== "install") return;
    busy.set(true);
    note.set("Installing…");
    try {
      let entries: ExtensionEntry[];
      try {
        entries = await installExtension(target, gitRef(), false);
      } catch (failure) {
        if (!message(failure).includes("update it instead")) throw failure;
        const again = await AlertDialog.show({
          title: "Update the installed extension?",
          description: "An extension with this id is already installed from a URL. Updating replaces it with this one and keeps its settings.",
          actions: [
            { id: "cancel", label: "Cancel", role: "cancel" },
            { id: "update", label: "Update" },
          ],
        });
        if (again.action !== "update") {
          note.set("");
          return;
        }
        entries = await installExtension(target, gitRef(), true);
      }
      props.onInstalled(entries);
      url.set("");
      gitRef.set("");
      note.set("Installed.");
    } catch (failure) {
      note.set(message(failure));
    } finally {
      busy.set(false);
    }
  }
  return (
    <If when={extensionInstallAvailable()}>
      <View testID="ext-install-card" style={{ gap: space.snug, padding: space.section, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>Install from Git</Text>
        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
          A repository with an extension.json at its root. It is installed for every workspace on this host.
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug, alignItems: "center" }}>
          <Input testID="ext-install-url" value={url()} placeholder="https://github.com/you/tool.git" autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => url.set(value)} style={{ ...inputStyle, flexGrow: 1, minWidth: 220 }} />
          <Input testID="ext-install-ref" value={gitRef()} placeholder="Branch or tag (optional)" autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => gitRef.set(value)} style={{ ...inputStyle, width: 170 }} />
          <Button testID="ext-install" disabled={props.disabled || busy() || !url().trim()} onPress={() => { void install(); }}
            style={{ ...button, backgroundColor: colors.primary }}>
            <Text style={{ color: "#ffffff", fontSize: fontSize.sm, fontWeight: 500 }}>Install</Text>
          </Button>
        </View>
        <If when={note()}>
          <Text testID="ext-install-note" style={{ color: colors.muted, fontSize: fontSize.sm }}>{note()}</Text>
        </If>
      </View>
    </If>
  );
}

/** Under an extension's row: Settings and, for one installed from a URL, Remove. */
export function ExtensionRowTools(props: {
  entry: ExtensionEntry;
  disabled: boolean;
  onChanged: (entries: ExtensionEntry[]) => void;
}) {
  const open = signal(false);
  const saved = signal<Record<string, string | boolean>>({});
  const secretsSet = signal<string[]>([]);
  const form = signal<Record<string, string | boolean>>({});
  const cleared = signal<string[]>([]);
  const note = signal("");
  const id = () => props.entry.id;
  const settings = () => props.entry.contributes.settings ?? [];

  async function load() {
    const state = await extensionSettings(id());
    saved.set(state?.values ?? {});
    secretsSet.set(state?.secretsSet ?? []);
    form.set({ ...(state?.values ?? {}) });
    cleared.set([]);
  }
  async function toggle() {
    if (open()) {
      open.set(false);
      return;
    }
    note.set("");
    try {
      await load();
      open.set(true);
    } catch (failure) {
      note.set(message(failure));
    }
  }
  async function save() {
    const kinds = Object.fromEntries(settings().map((setting) => [setting.key, setting.kind])) as Record<string, ExtensionSettingSpec["kind"]>;
    const changes = settingsChanges(kinds, saved(), form(), cleared());
    try {
      const state = await saveExtensionSettings(id(), changes);
      saved.set(state?.values ?? {});
      secretsSet.set(state?.secretsSet ?? []);
      form.set({ ...(state?.values ?? {}) });
      cleared.set([]);
      note.set("Saved.");
    } catch (failure) {
      note.set(message(failure));
    }
  }
  async function remove() {
    const answer = await AlertDialog.show({
      title: `Remove ${props.entry.name || id()}?`,
      description: "This deletes the extension's folder and its saved settings on this host.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "remove", label: "Remove", role: "destructive" },
      ],
    });
    if (answer.action !== "remove") return;
    try {
      props.onChanged(await uninstallExtension(id()));
    } catch (failure) {
      note.set(message(failure));
    }
  }
  return (
    <View style={{ gap: space.snug }}>
      <If when={props.entry.installedFrom}>
        <Text testID={"ext-from-" + id()} class="truncate" style={{ color: colors.subtle, fontSize: fontSize.sm }}>{`From ${props.entry.installedFrom}`}</Text>
      </If>
      <If when={(props.entry.contributes.keybindings ?? []).length > 0}>
        <Text testID={"ext-keys-" + id()} style={{ color: colors.subtle, fontSize: fontSize.sm }}>
          {"Keys: " + (props.entry.contributes.keybindings ?? []).map((binding) => {
            const command = props.entry.contributes.commands.find((item) => item.id === binding.command);
            return `${binding.key} runs ${command?.title ?? binding.command}`;
          }).join(", ")}
        </Text>
      </If>
      <If when={(props.entry.contributes.events ?? []).length > 0}>
        <Text testID={"ext-events-" + id()} style={{ color: colors.subtle, fontSize: fontSize.sm }}>
          {"Runs on: " + Array.from(new Set((props.entry.contributes.events ?? []).flatMap((handler) => handler.on))).join(", ")}
        </Text>
      </If>
      <View style={{ flexDirection: "row", gap: space.snug }}>
        <If when={settings().length > 0 && !props.entry.error}>
          <Button testID={"ext-settings-" + id()} disabled={props.disabled} onPress={() => { void toggle(); }} style={{ ...button, backgroundColor: colors.selected }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{open() ? "Hide settings" : "Settings"}</Text>
          </Button>
        </If>
        <If when={props.entry.installedFrom}>
          <Button testID={"ext-remove-" + id()} disabled={props.disabled} onPress={() => { void remove(); }} style={{ ...button, backgroundColor: colors.selected }}>
            <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>Remove</Text>
          </Button>
        </If>
      </View>
      <If when={open()}>
        <View testID={"ext-settings-form-" + id()} style={{ gap: space.cozy, paddingTop: space.snug }}>
          <Each of={settings()} key={(setting) => setting.key}>
            {(setting) => {
              const key = () => setting().key;
              const value = () => form()[key()];
              const setValue = (next: string | boolean) => form.set({ ...form(), [key()]: next });
              const isSet = () => secretsSet().includes(key()) && !cleared().includes(key());
              return (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.cozy }}>
                  <View style={{ flexGrow: 1, flexBasis: 160, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{setting().title}</Text>
                    <If when={setting().description}>
                      <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{setting().description}</Text>
                    </If>
                  </View>
                  <If when={setting().kind === "switch"}>
                    <UiSwitch testID={`ext-setting-${id()}-${key()}`} label={setting().title} checked={value() === true}
                      onChange={(checked) => setValue(checked)} />
                  </If>
                  <If when={setting().kind === "text"}>
                    <Input testID={`ext-setting-${id()}-${key()}`} value={typeof value() === "string" ? value() as string : ""}
                      autoCorrect={false} autoCapitalize="none" onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle, width: 220 }} />
                  </If>
                  <If when={setting().kind === "secret"}>
                    <Input testID={`ext-setting-${id()}-${key()}`} masked value={typeof value() === "string" ? value() as string : ""}
                      placeholder={isSet() ? "Saved; type to replace" : "Not set"} autoCorrect={false} autoCapitalize="none"
                      onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle, width: 180 }} />
                    <If when={isSet()}>
                      <Button testID={`ext-setting-clear-${id()}-${key()}`} onPress={() => cleared.set([...cleared(), key()])} style={button}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Clear</Text>
                      </Button>
                    </If>
                  </If>
                </View>
              );
            }}
          </Each>
          <View style={{ flexDirection: "row" }}>
            <Button testID={"ext-settings-save-" + id()} onPress={() => { void save(); }} style={{ ...button, backgroundColor: colors.primary }}>
              <Text style={{ color: "#ffffff", fontSize: fontSize.sm, fontWeight: 500 }}>Save settings</Text>
            </Button>
          </View>
        </View>
      </If>
      <If when={note()}>
        <Text testID={"ext-note-" + id()} style={{ color: colors.muted, fontSize: fontSize.sm }}>{note()}</Text>
      </If>
    </View>
  );
}
