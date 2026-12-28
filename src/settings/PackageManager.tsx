// Settings ▸ Packages: install a package from a Git URL, remove one that was
// installed that way, and fill in a package's own settings.
import { signal, Text, View } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { keystrokeLabel } from "../keybindings";
import { isGitUrl, type PackageEntry, type PackageSetting } from "../packages";
import { installPackage, packageInstallAvailable, packageSettings, savePackageSettings, settingsChanges, uninstallPackage } from "../state/packageInstall";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../theme";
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
export function PackageInstallCard(props: {
  host: string;
  disabled: boolean;
  onInstalled: (entries: PackageEntry[]) => void;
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
      title: "Install this package?",
      description: `${target} will be copied to ${props.host}, and its blocks will run there in every workspace where it is on. Install only packages you trust.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "install", label: "Install" },
      ],
    });
    if (answer.action !== "install") return;
    busy.set(true);
    note.set("Installing…");
    try {
      let entries: PackageEntry[];
      try {
        entries = await installPackage(target, gitRef(), false);
      } catch (failure) {
        if (!message(failure).includes("update it instead")) throw failure;
        const again = await AlertDialog.show({
          title: "Update the installed package?",
          description: "A package with this id is already installed from a URL. Updating replaces it with this one and keeps its settings.",
          actions: [
            { id: "cancel", label: "Cancel", role: "cancel" },
            { id: "update", label: "Update" },
          ],
        });
        if (again.action !== "update") {
          note.set("");
          return;
        }
        entries = await installPackage(target, gitRef(), true);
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
    <If when={packageInstallAvailable()}>
      <View testID="pkg-install-card" style={{ gap: space.snug, padding: space.section, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>Install from Git</Text>
        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
          A repository with an outpost.json at its root. It is installed for every workspace on this host.
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug, alignItems: "center" }}>
          <Input testID="pkg-install-url" value={url()} placeholder="https://github.com/you/tool.git" autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => url.set(value)} style={{ ...inputStyle, flexGrow: 1, minWidth: 220 }} />
          <Input testID="pkg-install-ref" value={gitRef()} placeholder="Branch or tag (optional)" autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => gitRef.set(value)} style={{ ...inputStyle, width: 170 }} />
          <Button testID="pkg-install" disabled={props.disabled || busy() || !url().trim()} onPress={() => { void install(); }}
            style={{ ...button, backgroundColor: colors.primary }}>
            <Text style={{ color: "#ffffff", fontSize: fontSize.sm, fontWeight: 500 }}>Install</Text>
          </Button>
        </View>
        <If when={note()}>
          <Text testID="pkg-install-note" style={{ color: colors.muted, fontSize: fontSize.sm }}>{note()}</Text>
        </If>
      </View>
    </If>
  );
}

/** Under a package's row: Settings and, for one installed from a URL, Remove. */
export function PackageRowTools(props: {
  entry: PackageEntry;
  disabled: boolean;
  onChanged: (entries: PackageEntry[]) => void;
}) {
  const open = signal(false);
  const saved = signal<Record<string, string | boolean>>({});
  const secretsSet = signal<string[]>([]);
  const form = signal<Record<string, string | boolean>>({});
  const cleared = signal<string[]>([]);
  const note = signal("");
  const id = () => props.entry.id;
  const settings = () => props.entry.settings;
  const keys = () => props.entry.kinds.flatMap((kind) => kind.methods.flatMap((method) => method.key ? [`${keystrokeLabel(method.key)} runs ${method.palette ?? method.name}`] : []));
  const roles = () => props.entry.kinds.flatMap((kind) => kind.roles.filter((role) => role !== "viewer").map((role) => {
    if (role === "formatter") return `${kind.title} formats ${kind.formats.map((ext) => "." + ext).join(", ")}`;
    if (role === "language") return `${kind.title} is a language server for ${kind.languages.map((language) => language.id).join(", ")}`;
    return `${kind.title} can be the ${role} (roles.${role}: "${props.entry.id}/${kind.kind}")`;
  }));
  const services = () => props.entry.kinds.filter((kind) => kind.autostart).map((kind) => kind.subscribe.length ? `${kind.title} (on ${kind.subscribe.join(", ")})` : kind.title);

  async function load() {
    const state = await packageSettings(id());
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
    const kinds = Object.fromEntries(settings().map((setting) => [setting.key, setting.kind])) as Record<string, PackageSetting["kind"]>;
    const changes = settingsChanges(kinds, saved(), form(), cleared());
    try {
      const state = await savePackageSettings(id(), changes);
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
      description: "This deletes the package's folder and its saved settings on this host.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "remove", label: "Remove", role: "destructive" },
      ],
    });
    if (answer.action !== "remove") return;
    try {
      props.onChanged(await uninstallPackage(id()));
    } catch (failure) {
      note.set(message(failure));
    }
  }
  return (
    <View style={{ gap: space.snug }}>
      <If when={props.entry.installedFrom}>
        <Text testID={"pkg-from-" + id()} class="truncate" style={{ color: colors.subtle, fontSize: fontSize.sm }}>{`From ${props.entry.installedFrom}`}</Text>
      </If>
      <If when={keys().length > 0}>
        <Text testID={"pkg-keys-" + id()} style={{ color: colors.subtle, fontSize: fontSize.sm }}>
          {"Keys: " + keys().join(", ")}
        </Text>
      </If>
      <If when={roles().length > 0}>
        <Text testID={"pkg-roles-" + id()} style={{ color: colors.subtle, fontSize: fontSize.sm }}>
          {roles().join("; ")}
        </Text>
      </If>
      <If when={services().length > 0}>
        <Text testID={"pkg-services-" + id()} style={{ color: colors.subtle, fontSize: fontSize.sm }}>
          {"Runs in the background: " + services().join(", ")}
        </Text>
      </If>
      <View style={{ flexDirection: "row", gap: space.snug }}>
        <If when={settings().length > 0 && !props.entry.error}>
          <IconButton testID={"pkg-settings-" + id()} icon="sliders-horizontal" label={open() ? t("packages.hideSettings") : t("packages.settings")} selected={open()}
            disabled={props.disabled} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void toggle(); }} />
        </If>
        <If when={props.entry.installedFrom}>
          <IconButton testID={"pkg-remove-" + id()} icon="trash-2" label={t("packages.remove")} disabled={props.disabled}
            size={layout.controlSm} iconSize={layout.iconSm} onPress={() => { void remove(); }} />
        </If>
      </View>
      <If when={open()}>
        <View testID={"pkg-settings-form-" + id()} style={{ gap: space.cozy, paddingTop: space.snug }}>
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
                    <UiSwitch testID={`pkg-setting-${id()}-${key()}`} label={setting().title} checked={value() === true}
                      onChange={(checked) => setValue(checked)} />
                  </If>
                  <If when={setting().kind === "text"}>
                    <Input testID={`pkg-setting-${id()}-${key()}`} value={typeof value() === "string" ? value() as string : ""}
                      autoCorrect={false} autoCapitalize="none" onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle, width: 220 }} />
                  </If>
                  <If when={setting().kind === "secret"}>
                    <Input testID={`pkg-setting-${id()}-${key()}`} masked value={typeof value() === "string" ? value() as string : ""}
                      placeholder={isSet() ? "Saved; type to replace" : "Not set"} autoCorrect={false} autoCapitalize="none"
                      onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle, width: 180 }} />
                    <If when={isSet()}>
                      <Button testID={`pkg-setting-clear-${id()}-${key()}`} onPress={() => cleared.set([...cleared(), key()])} style={button}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Clear</Text>
                      </Button>
                    </If>
                  </If>
                </View>
              );
            }}
          </Each>
          <View style={{ flexDirection: "row" }}>
            <Button testID={"pkg-settings-save-" + id()} onPress={() => { void save(); }} style={{ ...button, backgroundColor: colors.primary }}>
              <Text style={{ color: "#ffffff", fontSize: fontSize.sm, fontWeight: 500 }}>Save settings</Text>
            </Button>
          </View>
        </View>
      </If>
      <If when={note()}>
        <Text testID={"pkg-note-" + id()} style={{ color: colors.muted, fontSize: fontSize.sm }}>{note()}</Text>
      </If>
    </View>
  );
}
