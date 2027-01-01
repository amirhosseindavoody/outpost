// New releases: a look for one now and then, a panel with what changed in it,
// and the same panel for this version on the first start after an update.
import { computed, effect, keymap, openUrl, Overlay, platform, signal, Text, untracked, View } from "nsh";
import { Application } from "nsh/desktop";
import { Releases } from "outpost-native";
import { t } from "../i18n";
import { MarkdownPreview } from "../MarkdownPreview";
import { colors, fontSize, space } from "../theme";
import { Button, ButtonRow, PanelFrame, Scrim } from "../ui";
import { px, textPx } from "../uiScale";

export type Release = {
  current: string;
  version: string;
  newer: boolean;
  /** Markdown, empty when there is none. */
  notes: string;
  page: string;
  /** Whether this window can replace itself. */
  installable: boolean;
  /** `outpost update` in a terminal does it. */
  command?: boolean;
};

const EVERY = 24 * 60 * 60 * 1000;

/** What a panel shows: a release to get, or what the one that runs brought. */
export type Shown = { release: Release; about: "update" | "notes" };

export function createUpdates(options: { enabled: () => boolean; /** The folder to open again after an update. */ target: () => string; notify: (message: string) => void; onError: (failure: unknown) => void }) {
  const available = signal<Release | null>(null);
  const shown = signal<Shown | null>(null);
  const working = signal(false);

  async function look(byHand: boolean) {
    const release = JSON.parse(await Releases.latest()) as Release;
    available.set(release.newer ? release : null);
    if (!byHand) return;
    if (release.newer) shown.set({ release, about: "update" });
    else options.notify(t("updates.none", { version: release.current }));
  }
  async function notes() {
    shown.set({ release: JSON.parse(await Releases.notes()) as Release, about: "notes" });
  }

  // On its own, so that settings that load again don't start another look.
  const enabled = computed(options.enabled);
  effect(() => {
    if (!enabled()) return;
    // Without a network there is simply nothing new.
    const quietly = () => { void look(false).catch(() => {}); };
    untracked(() => {
      if (Releases.justUpdated() === true) void notes().catch(() => {});
    });
    const first = setTimeout(quietly, 5000);
    const timer = setInterval(quietly, EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  });

  async function installCommand() {
    const { path, folder, found } = JSON.parse(await Promise.resolve(Releases.installCommand())) as { path: string; folder: string; found: boolean };
    options.notify(t(found ? "command.installed" : "command.installedApart", { path, folder }));
  }

  return {
    available,
    shown,
    working,
    /** What the command palette offers. Windows' installers put the command in place. */
    commands: {
      "check-updates": () => look(true),
      "whats-new": notes,
      ...(platform.os === "windows" ? {} : { "install-command": installCommand }),
    } as Record<string, () => Promise<void>>,
    show: () => {
      const release = available();
      if (release) shown.set({ release, about: "update" });
    },
    close: () => { if (!working()) shown.set(null); },
    async install() {
      working.set(true);
      try {
        await Releases.install();
        if (Releases.openAfter(options.target()) === true) Application.quit();
        else Application.restart();
      } catch (failure) {
        working.set(false);
        options.onError(failure);
      }
    },
  };
}

export type Updates = ReturnType<typeof createUpdates>;

export function UpdatePanel(props: { updates: Updates; shown: Shown; onError: (failure: unknown) => void }) {
  const { updates } = props;
  const release = () => props.shown.release;
  keymap.bind({ escape: updates.close }, { when: "always", overFocused: true });
  return (
    <Overlay onCancel={updates.close} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: space.group }}>
      <Scrim testID="update-backdrop" />
      <PanelFrame testID="update" width={px(560)} maxWidth="100%" elevation="dialog" padding={space.wide}>
        <Text testID="update-title" style={{ color: colors.foreground, fontSize: textPx(18), fontWeight: 600 }}>
          {t(props.shown.about === "update" ? "updates.available" : "updates.new", { version: release().version })}
        </Text>
        <View style={{ height: px(320), marginVertical: space.comfy }}>
          <If when={release().notes} else={<Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{t("updates.noNotes")}</Text>}>
            <MarkdownPreview testID="update-notes" path="" markdown={release().notes} onEdit={() => {}} onOpenFile={async () => {}} onError={props.onError} />
          </If>
        </View>
        <If when={props.shown.about === "update" && !release().installable && release().command}>
          <Text testID="update-how" style={{ color: colors.muted, fontSize: fontSize.sm, marginBottom: space.comfy }}>{t("updates.how")}</Text>
        </If>
        <ButtonRow>
          <Button testID="update-page" variant="ghost" label={t("updates.page")} onPress={() => { void openUrl(release().page).catch(props.onError); }} />
          <Button testID="update-close" variant="secondary" disabled={updates.working()} label={t(props.shown.about === "update" ? "updates.later" : "ui.close")} onPress={updates.close} />
          <If when={props.shown.about === "update" && release().installable}>
            <Button testID="update-install" variant="primary" disabled={updates.working()} label={t(updates.working() ? "updates.installing" : "updates.install")} onPress={() => { void updates.install(); }} />
          </If>
        </ButtonRow>
      </PanelFrame>
    </Overlay>
  );
}
