// Settings ▸ Packages: the packages of the host and the workspace, and the
// official ones to add. Adding from elsewhere, removing, and a package's own
// settings are in PackageManager.tsx.
import { effect, signal, Text, View } from "nsh";
import { AlertDialog } from "nsh/base";
import { IconButton } from "../Icon";
import { rtlLabel, t } from "../i18n";
import { compileHighlighters, describeRequirements, flattenColorTokens, unmetRequirements, type PackageEntry, type PackageOffer } from "../packages";
import { installPackage, officialPackages, packageUpdates } from "../state/packageInstall";
import { listThemes } from "../themes";
import { colors, fontSize, radius, space } from "../theme";
import { Segmented, Switch } from "../ui";
import { message, OfferRow, PackageAddCard, PackageRowTools } from "./PackageManager";
import { px } from "../uiScale";
import { useHost } from "../host";

const note = () => ({ color: colors.muted, fontSize: fontSize.sm });
const card = () => ({ backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: "hidden" as const });

const themeNames = (entry: PackageEntry) => listThemes(entry.themes, colors).filter((theme) => theme.file).map((theme) => theme.name).join(", ");

export function PackagesPage(props: {
  packages: PackageEntry[];
  busy: boolean;
  hasWorkspace: boolean;
  /** Where the daemon runs, for the questions. */
  host: string;
  onEnable: (id: string, enabled: boolean) => void;
  onReload: () => void;
  onChanged: (entries: PackageEntry[]) => void;
}) {
  const workspaceHost = useHost();
  const view = signal<"installed" | "browse">("installed");
  const adding = signal(false);
  const updates = signal<Record<string, string>>({});
  const offers = signal<PackageOffer[] | null>(null);
  const working = signal("");
  const failure = signal("");

  async function look() {
    try {
      updates.set(await packageUpdates(workspaceHost));
    } catch {
      // No network, or an older daemon: nothing to offer.
      updates.set({});
    }
  }
  // Once the page shows: packages may have been added from the command line
  // since the workspace opened, and the sources may have newer versions.
  effect(() => {
    if (!props.hasWorkspace) return;
    queueMicrotask(props.onReload);
    void look();
  });

  async function browse() {
    view.set("browse");
    if (offers()) return;
    failure.set("");
    try {
      offers.set(await officialPackages(workspaceHost));
    } catch (error) {
      failure.set(message(error));
    }
  }

  async function run(id: string, source: string, update: boolean) {
    working.set(id);
    failure.set("");
    try {
      const done = await installPackage(workspaceHost, source, { update, only: [id] });
      if ("packages" in done) props.onChanged(done.packages);
      const { [id]: _, ...rest } = updates();
      updates.set(rest);
    } catch (error) {
      failure.set(message(error));
    } finally {
      working.set("");
    }
  }

  async function add(offer: PackageOffer) {
    const answer = await AlertDialog.show({
      title: t("packages.confirm", { name: offer.name }),
      description: t("packages.confirmAbout", { host: props.host }),
      actions: [
        { id: "cancel", label: t("dialog.cancel"), role: "cancel" },
        { id: "install", label: t("packages.install") },
      ],
    });
    if (answer.action === "install") await run(offer.id, `official:${offer.id}`, false);
  }

  const installed = (id: string) => props.packages.some((entry) => entry.id === id);

  return (
    <View style={{ gap: space.cozy }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
        <Text style={{ flex: 1, color: colors.muted, fontSize: fontSize.label, fontWeight: 600, ...rtlLabel }}>{t("settings.section.packages")}</Text>
        <If when={props.hasWorkspace}>
          <Segmented testID="packages-view" label={t("settings.section.packages")} value={view()}
            options={[{ value: "installed", label: t("packages.installed") }, { value: "browse", label: t("packages.browse") }]}
            onChange={(next) => { if (next === "browse") void browse(); else view.set("installed"); }} />
          <IconButton testID="packages-add" icon="plus" label={t("packages.add")} selected={adding()} onPress={() => adding.set(!adding())} />
          <IconButton testID="reload-packages" icon="refresh-cw" label={t("packages.reload")} disabled={props.busy}
            onPress={() => { props.onReload(); offers.set(null); void look(); if (view() === "browse") void browse(); }} />
        </If>
      </View>
      <Text testID="packages-trust-note" style={{ ...note(), ...rtlLabel }}>{t("packages.about")}</Text>
      <If when={!props.hasWorkspace}>
        <Text style={{ ...note(), ...rtlLabel }}>{t("packages.noWorkspace")}</Text>
      </If>
      <If when={props.hasWorkspace && adding()}>
        <PackageAddCard host={props.host} disabled={props.busy} onInstalled={(entries) => { props.onChanged(entries); view.set("installed"); }} />
      </If>
      <If when={failure()}>
        <Text testID="packages-failure" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{failure()}</Text>
      </If>

      <If when={view() === "browse" && props.hasWorkspace}>
        <If when={!offers() && !failure()}>
          <Text style={{ ...note(), ...rtlLabel }}>{t("packages.loading")}</Text>
        </If>
        <If when={(offers() ?? []).length > 0}>
          <View testID="packages-official" style={card()}>
            <Each of={offers() ?? []} key={(offer) => offer.id}>
              {(offer, index) => (
                <OfferRow offer={offer()} first={index() === 0}>
                  <If when={installed(offer().id)}>
                    <Text testID={"offer-installed-" + offer().id} style={{ ...note(), ...rtlLabel }}>{t("packages.installed")}</Text>
                  </If>
                  <If when={!installed(offer().id)}>
                    <IconButton testID={"offer-install-" + offer().id} icon="download" label={t("packages.install")}
                      disabled={props.busy || working() !== ""} onPress={() => { void add(offer()); }} />
                  </If>
                </OfferRow>
              )}
            </Each>
          </View>
        </If>
      </If>

      <If when={view() === "installed" && props.hasWorkspace && props.packages.length === 0}>
        <Text testID="packages-empty" style={{ ...note(), ...rtlLabel }}>{t("packages.none")}</Text>
      </If>
      <If when={view() === "installed" && props.packages.length > 0}>
        <View style={card()}>
          <Each of={props.packages} key={(item) => `${item.source}:${item.id}`}>
            {(item, index) => {
              const problems = () => compileHighlighters(
                [{ ...item(), enabled: true, error: undefined }],
                flattenColorTokens(colors),
              ).filter((highlighter) => highlighter.error);
              const unmet = () => unmetRequirements(item());
              const newer = () => item().installedFrom ? updates()[item().id] : undefined;
              return (
                <View
                  testID={"package-row-" + item().source + "-" + item().id}
                  style={{
                    opacity: unmet().length ? 0.6 : 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: space.base,
                    paddingHorizontal: space.section,
                    paddingVertical: space.comfy,
                    borderTopWidth: index() === 0 ? 0 : 1,
                    borderColor: colors.border,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: px(2) }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>{item().name}</Text>
                    <Text style={note()}>{`${item().id} · ${item().version} · ${item().source}`}</Text>
                    <If when={item().description}>
                      <Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{item().description}</Text>
                    </If>
                    <If when={item().themes.length > 0}>
                      <Text testID={"package-themes-" + item().id} style={{ color: colors.subtle, fontSize: fontSize.sm }}>{t("packages.themes", { names: themeNames(item()) })}</Text>
                    </If>
                    <If when={unmet().length > 0}>
                      <Text testID={"package-needs-" + item().id} style={{ color: colors.warning, fontSize: fontSize.sm }}>
                        {`Needs ${describeRequirements(unmet())}, so it can't run here.`}
                      </Text>
                    </If>
                    <If when={item().error}>
                      <Text testID={"package-error-" + item().id} style={{ color: colors.destructive, fontSize: fontSize.sm }}>{item().error}</Text>
                    </If>
                    <Each of={problems()} key={(problem) => problem.id}>
                      {(problem) => (
                        <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>{`${problem().id}: ${problem().error}`}</Text>
                      )}
                    </Each>
                    <PackageRowTools entry={item()} disabled={props.busy} onChanged={props.onChanged} />
                  </View>
                  <If when={newer() !== undefined}>
                    <IconButton testID={"package-update-" + item().id} icon="arrow-up" color={colors.primary}
                      label={newer() ? t("packages.updateTo", { version: newer() ?? "" }) : t("packages.update")}
                      disabled={props.busy || working() !== ""} onPress={() => { void run(item().id, `installed:${item().id}`, true); }} />
                  </If>
                  <Switch
                    testID={"package-enabled-" + item().source + "-" + item().id}
                    label={"Enable " + item().name}
                    checked={item().enabled}
                    disabled={props.busy}
                    onChange={(checked) => props.onEnable(item().id, checked)}
                  />
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
