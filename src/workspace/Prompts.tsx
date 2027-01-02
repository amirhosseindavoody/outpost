// The permission requests that the workspace's agent sessions wait on: the
// bar at the top of the window, and a desktop notification while the user is
// in another app.
import { cleanup, computed, effect, Notifications, platform, signal, Text, untracked, View } from "nsh";
import { Application, focusedWindow, Window } from "nsh/desktop";
import { Notices } from "outpost-native";
import { answerAgentPermission } from "../agentClient";
import { t } from "../i18n";
import { Icon } from "../Icon";
import { createPromptNotifications, placeOf } from "../state/promptNotifications";
import { answeredElsewhere, barPrompts, listPrompts, promptKey, promptsAvailable, type PendingPrompt } from "../state/prompts";
import { colors, fontSize } from "../theme";
import { Button as UiButton } from "../ui";
import { layout, space } from "../ui/tokens";
import { useHost } from "../host";

type PromptDeps = {
  connected: () => boolean;
  /** The host and folder the window shows, or null. */
  place: () => string | null;
  /** The session the window shows in its selected tab, which asks there. */
  shownSession: () => string | null;
  /** `notifications.agents` in client.json. */
  notifications: () => boolean;
  openSession: (session: string) => void;
  notify: (message: string) => void;
  onError: (failure: unknown) => void;
  /** Whether the window has the workspace with this target loaded. */
  loaded: (target: string) => boolean;
};

const NOTICES = typeof Notices?.claim === "function";

export function createPrompts(deps: PromptDeps) {
  const workspaceHost = useHost();
  const all = signal<PendingPrompt[]>([]);
  const answering = signal<string | null>(null);
  let last: Promise<unknown> = Promise.resolve();

  /** Answers one request after another: a notification's button may be
   * pressed while the answer from the bar is still on its way. */
  function answer(prompt: PendingPrompt, optionId: string | null): Promise<void> {
    const turn = last.then(async () => {
      const key = promptKey(prompt);
      answering.set(key);
      try {
        await answerAgentPermission(workspaceHost, prompt.session, prompt.request_id, optionId ?? undefined);
      } catch (failure) {
        if (answeredElsewhere(failure)) deps.notify(t("prompts.answeredElsewhere", { title: prompt.title }));
        else deps.onError(failure);
      } finally {
        answering.set(null);
        all.set(all().filter((item) => promptKey(item) !== key));
      }
    });
    last = turn;
    void turn.then(refresh);
    return turn;
  }

  // Not each change of the workspace, only another one.
  const place = computed(() => (deps.connected() ? deps.place() : null));
  const desktop = createPromptNotifications({
    place: () => untracked(place),
    // Not `lifecycle()`, which stays "active" on Linux while another app has the keyboard (nsh 0.12.0).
    active: () => untracked(focusedWindow) !== null,
    enabled: () => NOTICES && untracked(deps.notifications),
    title: (prompt) => t("prompts.asks", { agent: prompt.agent || t("agent.untitled") }),
    show: async (notification) => await Notifications.requestPermission() === "granted" && Notifications.show(notification),
    close: (id) => { void Notifications.close(id).catch(() => {}); },
    claim: async (id) => !NOTICES || Notices.claim(id),
    release: async (id) => { if (NOTICES) await Notices.release(id); },
    leavePress: async (id, action) => { if (NOTICES) await Notices.leavePress(id, action); },
    takePress: async (id) => (NOTICES ? Notices.takePress(id) : null),
    list: () => listPrompts(workspaceHost),
    answer,
    open: (session) => {
      deps.openSession(session);
      // Windows brings forward the window that heard the press, which may show another folder.
      Window.get("main")?.focus();
    },
    missed: (reason) => deps.notify(t(reason === "answered" ? "prompts.gone" : "prompts.otherFolder")),
  });

  async function refresh() {
    if (!promptsAvailable(workspaceHost) || !untracked(deps.connected)) return;
    let next: PendingPrompt[];
    try {
      next = await listPrompts(workspaceHost);
    } catch {
      // An older daemon has no prompt list; sessions still ask in their own tab.
      return;
    }
    const before = untracked(all).map(promptKey).join(",");
    if (next.map(promptKey).join(",") !== before) all.set(next);
    await desktop.sync(next).catch(deps.onError);
  }

  effect(() => {
    if (!place()) return;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 1500);
    return () => {
      clearInterval(timer);
      desktop.clear();
    };
  });

  if (promptsAvailable(workspaceHost)) {
    const stop = Notifications.on("press", ({ id, action }) => {
      // Every loaded workspace hears the press: its own answers, or else the one on screen.
      const at = placeOf(id);
      if (untracked(place) !== at && (!untracked(workspaceHost.shown) || (at !== null && deps.loaded(at)))) return;
      void desktop.pressed(id, action ?? null).catch(deps.onError);
    });
    cleanup(stop);
    // On Linux a notification does nothing once its window is gone. On Windows and macOS a press opens outpost again.
    if (platform.os === "linux") cleanup(Application.on("quit", desktop.clear));
  }

  return { all, answering, answer, refresh, bar: () => barPrompts(all(), deps.shownSession()) };
}

export type Prompts = ReturnType<typeof createPrompts>;

/** A request in the bar, with the workspace that answers it. `place` names that one when it isn't on screen. */
export type BarPrompt = { prompt: PendingPrompt; from: Prompts; place?: string; onOpen: () => void };

/** The first request that no session on screen asks, with its options. */
export function PromptBar(props: { items: BarPrompt[] }) {
  return (
    <Each of={props.items.slice(0, 1)} key={(item) => `${item.place ?? ""} ${promptKey(item.prompt)}`}>
      {(item) => { const prompt = () => item().prompt; return (
        <View testID="prompt-bar" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.cozy, gap: space.comfy, backgroundColor: colors.primaryBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Icon name="bot" size={layout.iconSm} color={colors.muted} />
          <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{item().place
            ? t("prompts.asksIn", { agent: prompt().agent || t("agent.untitled"), name: item().place! })
            : t("prompts.asks", { agent: prompt().agent || t("agent.untitled") })}</Text>
          <Text testID="prompt-title" class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{prompt().title}</Text>
          <If when={props.items.length > 1}>
            <Text testID="prompt-count" style={{ color: colors.muted, fontSize: fontSize.label }}>{t("prompts.more", { count: String(props.items.length - 1) })}</Text>
          </If>
          <Each of={prompt().options.slice(0, 4)} key={(option) => option.id}>
            {(option) => (
              <UiButton testID={"prompt-option-" + option().id} size="sm"
                variant={option().kind.startsWith("allow") ? "primary" : "secondary"}
                label={option().name} disabled={item().from.answering() !== null}
                onPress={() => { void item().from.answer(prompt(), option().id); }} />
            )}
          </Each>
          <UiButton testID="prompt-open" size="sm" variant="ghost" label={t("prompts.open")} onPress={() => item().onOpen()} />
        </View>
      ); }}
    </Each>
  );
}
