// Settings ▸ Packages: add packages from a Git URL, a folder or a ZIP, remove
// one that was installed, and fill in a package's own settings.
import { signal, Text, View, type JSX } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { keystrokeLabel } from "../keybindings";
import type { PackageEntry, PackageOffer, PackageSetting } from "../packages";
import { installPackage, packageSettings, savePackageSettings, settingsChanges, uninstallPackage } from "../state/packageInstall";
import { IconButton } from "../Icon";
import { rtlLabel, t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../theme";
import { Button as TextButton, Switch as UiSwitch, Tick } from "../ui";
import { px } from "../uiScale";
import { useHost } from "../host";

const button = () => ({ paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base });
const inputStyle = () => ({
  color: colors.foreground,
  fontSize: fontSize.sm,
  paddingHorizontal: space.base,
  paddingVertical: space.cozy,
  backgroundColor: colors.background,
  borderRadius: radius.base,
  borderWidth: 1,
  borderColor: colors.border,
});

export function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/** One package to pick, with what is on its right as children. */
export function OfferRow(props: { offer: PackageOffer; first: boolean; children: JSX.Element }) {
  return (
    <View testID={"offer-" + props.offer.id} style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.section, paddingVertical: space.comfy, borderTopWidth: props.first ? 0 : 1, borderColor: colors.border }}>
      <View style={{ flex: 1, minWidth: 0, gap: px(2) }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>{props.offer.name}</Text>
        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{`${props.offer.id} · ${props.offer.version}`}</Text>
        <If when={props.offer.description}>
          <Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{props.offer.description}</Text>
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** Adds packages from a source the user names. `host` is where the daemon runs. */
export function PackageAddCard(props: {
  host: string;
  disabled: boolean;
  onInstalled: (entries: PackageEntry[]) => void;
}) {
  const workspaceHost = useHost();
  const source = signal("");
  const gitRef = signal("");
  const busy = signal(false);
  const note = signal("");
  /** The packages of a source with several, and the ones ticked. */
  const offers = signal<PackageOffer[]>([]);
  const wanted = signal<string[]>([]);
  // Only Git URLs have branches: a path starts with / or ~.
  const isPath = () => /^[/~]/.test(source().trim());

  function change(next: string) {
    source.set(next);
    offers.set([]);
    wanted.set([]);
    note.set("");
  }

  async function install() {
    const from = source().trim();
    if (offers().length === 0) {
      const answer = await AlertDialog.show({
        title: t("packages.confirm", { name: from }),
        description: t("packages.confirmAbout", { host: props.host }),
        actions: [
          { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
          { id: "install", label: t("packages.install") },
        ],
      });
      if (answer.action !== "install") return;
    }
    busy.set(true);
    note.set(t("packages.installing"));
    const options = { gitRef: isPath() ? "" : gitRef(), only: wanted() };
    try {
      let done;
      try {
        done = await installPackage(workspaceHost, from, options);
      } catch (failure) {
        if (!message(failure).includes("update it instead")) throw failure;
        const again = await AlertDialog.show({
          title: t("packages.replace"),
          description: t("packages.replaceAbout"),
          actions: [
            { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
            { id: "update", label: t("packages.update") },
          ],
        });
        if (again.action !== "update") {
          note.set("");
          return;
        }
        done = await installPackage(workspaceHost, from, { ...options, update: true });
      }
      if ("offers" in done) {
        offers.set(done.offers);
        wanted.set([]);
        note.set(t("packages.several"));
        return;
      }
      props.onInstalled(done.packages);
      change("");
      gitRef.set("");
      note.set(t("packages.done"));
    } catch (failure) {
      note.set(message(failure));
    } finally {
      busy.set(false);
    }
  }
  const toggle = (id: string) => wanted.set(wanted().includes(id) ? wanted().filter((item) => item !== id) : [...wanted(), id]);
  return (
    <View testID="pkg-install-card" style={{ gap: space.base, padding: space.section, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.snug, alignItems: "center" }}>
        <Input testID="pkg-install-url" value={source()} placeholder={t("packages.source", { host: props.host })} autoCorrect={false} autoCapitalize="none"
          onChange={({ value }) => change(value)} style={{ ...inputStyle(), flexGrow: 1, minWidth: px(220) }} />
        <If when={!isPath()}>
          <Input testID="pkg-install-ref" value={gitRef()} placeholder={t("packages.ref")} autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => gitRef.set(value)} style={{ ...inputStyle(), width: px(170) }} />
        </If>
        <TextButton testID="pkg-install" variant="primary" size="sm" label={t("packages.install")} onPress={() => { void install(); }}
          disabled={props.disabled || busy() || !source().trim() || (offers().length > 0 && wanted().length === 0)} />
      </View>
      <If when={note()}>
        <Text testID="pkg-install-note" style={{ color: colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{note()}</Text>
      </If>
      <If when={offers().length > 0}>
        <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }}>
          <Each of={offers()} key={(offer) => offer.id}>
            {(offer, index) => (
              <OfferRow offer={offer()} first={index() === 0}>
                <Tick testID={"offer-tick-" + offer().id} label={offer().name} checked={wanted().includes(offer().id)} onChange={() => toggle(offer().id)} />
              </OfferRow>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

/** Under a package's row: Settings and, for an installed one, Remove. */
export function PackageRowTools(props: {
  entry: PackageEntry;
  disabled: boolean;
  onChanged: (entries: PackageEntry[]) => void;
}) {
  const workspaceHost = useHost();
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
    const state = await packageSettings(workspaceHost, id());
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
      const state = await savePackageSettings(workspaceHost, id(), changes);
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
      props.onChanged(await uninstallPackage(workspaceHost, id()));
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
                  <View style={{ flexGrow: 1, flexBasis: px(160), minWidth: 0, gap: px(2) }}>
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
                      autoCorrect={false} autoCapitalize="none" onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle(), width: px(220) }} />
                  </If>
                  <If when={setting().kind === "secret"}>
                    <Input testID={`pkg-setting-${id()}-${key()}`} masked value={typeof value() === "string" ? value() as string : ""}
                      placeholder={isSet() ? "Saved; type to replace" : "Not set"} autoCorrect={false} autoCapitalize="none"
                      onChange={({ value: next }) => setValue(next)} style={{ ...inputStyle(), width: px(180) }} />
                    <If when={isSet()}>
                      <Button testID={`pkg-setting-clear-${id()}-${key()}`} onPress={() => cleared.set([...cleared(), key()])} style={button()}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Clear</Text>
                      </Button>
                    </If>
                  </If>
                </View>
              );
            }}
          </Each>
          <View style={{ flexDirection: "row" }}>
            <Button testID={"pkg-settings-save-" + id()} onPress={() => { void save(); }} style={{ ...button(), backgroundColor: colors.primary }}>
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
