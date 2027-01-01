import { Scroll, Text, View, signal } from "nsh";
import { Button, Popover } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { agentStatusText, type PtySession } from "./TerminalPane";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { tryParseJsonObject } from "./settings";
import { colors, fontSize, layout, radius, space } from "./theme";
import { Appear, PanelHeader, popoverStyle } from "./ui";
import { px } from "./uiScale";

/** The daemon's own list (crates/outpostd/src/shell.rs), when its configuration names no agents. */
const DEFAULT_AGENTS = ["Codex", "Claude Code", "Claude Code ACP", "Codex ACP", "Cursor", "Cursor Agent", "Gemini", "GitHub Copilot", "OpenCode"];

/** The names of the agents in the daemon's configuration. */
export function configuredAgents(json: string): string[] {
  const { agents } = tryParseJsonObject(json);
  if (!Array.isArray(agents)) return DEFAULT_AGENTS;
  return agents.flatMap((agent: { name?: unknown; command?: unknown } | null) => (
    typeof agent?.name === "string" && agent.name.trim() && typeof agent.command === "string" && agent.command.trim() ? [agent.name.trim()] : []
  ));
}

export function AgentsPanel(props: {
  names: string[];
  sessions: PtySession[];
  selected: string | null;
  busy: boolean;
  notice: string | null;
  onStart: (name: string) => void;
  onSelect: (session: PtySession) => void;
  onClose: (id: string) => void;
  onRefresh: () => void;
  onSettings: () => void;
  /** Entries the Agents view puts first in the "…" menu, to go back to its sessions. */
  menu?: MenuItem[];
}) {
  const pickerOpen = signal(false);

  function launch(name: string) {
    pickerOpen.set(false);
    props.onStart(name);
  }

  function openMore() {
    void Menu.popup([
      ...(props.menu ?? []),
      { label: t("agent.refresh"), disabled: props.busy, onSelect: props.onRefresh },
      { label: t("agent.configure"), onSelect: props.onSettings },
    ]).catch(() => undefined);
  }

  return (
    <View testID="agents-panel" style={{ flex: 1, minHeight: 0 }}>
      <PanelHeader view="agents" title={t("agent.terminalAgents")}>
          <Popover
            open={pickerOpen()}
            onOpenChange={({ open }) => pickerOpen.set(open)}
            placement="bottom"
            align="end"
            offset={px(4)}
            popupStyle={popoverStyle({ width: px(200) })}
            trigger={
              <IconButton
                testID="new-agent"
                icon="plus"
                label="New agent session"
                hasPopup
                expanded={pickerOpen()}
                disabled={props.busy}
                selected={pickerOpen()}
                size={layout.controlXs}
                iconSize={layout.iconSm}
              />
            }
          >
            <Appear testID="agent-launcher-menu" style={{ gap: space.tight }}>
              <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.cozy, paddingVertical: space.tight }}>
                {t("agent.new")}
              </Text>
              <If when={props.names.length > 0} else={
                <Button
                  testID="agent-launcher-settings"
                  onPress={() => { pickerOpen.set(false); props.onSettings(); }}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.cozy, paddingVertical: space.cozy, borderRadius: radius.base }}
                >
                  <Icon name="sliders-horizontal" size={layout.iconXs} color={colors.muted} />
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Configure agents</Text>
                </Button>
              }>
                <Each of={props.names} key={(name) => name}>
                  {(name) => (
                    <Button
                      testID={"start-agent-" + name()}
                      disabled={props.busy}
                      onPress={() => launch(name())}
                      hoverStyle={{ backgroundColor: colors.accent }}
                      style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.cozy, paddingVertical: space.cozy, borderRadius: radius.base }}
                    >
                      <Icon name="bot" size={layout.iconXs} color={colors.primary} />
                      <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>Start {name()}</Text>
                    </Button>
                  )}
                </Each>
              </If>
            </Appear>
          </Popover>
          <IconButton testID="agents-more" icon="ellipsis" label={t("ui.more")} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={openMore} />
      </PanelHeader>
      <If when={Boolean(props.notice)}>
        <View testID="agent-restart-notice" style={{
          margin: space.cozy,
          paddingHorizontal: space.comfy,
          paddingVertical: space.cozy,
          borderRadius: radius.base,
          backgroundColor: colors.warningBg,
        }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{props.notice}</Text>
        </View>
      </If>
      <If when={props.sessions.length > 0} else={
        <View
          testID="agents-empty"
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: space.page,
            paddingVertical: space.wide,
            gap: space.comfy,
          }}
        >
          <View
            style={{
              width: px(40),
              height: px(40),
              borderRadius: radius.lg,
              backgroundColor: colors.elevated,
              borderWidth: 1,
              borderColor: colors.border,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon testID="agents-empty-icon" name="bot" size={layout.activityIcon} color={colors.muted} />
          </View>
          <View style={{ alignItems: "center", gap: space.tight }}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>No agent sessions</Text>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm, textAlign: "center" }}>
              Run an agent CLI in this workspace.
            </Text>
          </View>
          <If when={props.names.length > 0} else={
            <Button
              testID="agents-empty-action"
              onPress={props.onSettings}
              hoverStyle={{ backgroundColor: colors.selected }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: space.cozy,
                paddingHorizontal: space.section,
                height: layout.controlMd,
                borderRadius: radius.base,
                backgroundColor: colors.accent,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Icon name="sliders-horizontal" size={layout.iconXs} color={colors.foreground} />
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>Configure agents</Text>
            </Button>
          }>
            <Button
              testID={props.names.length === 1 ? "start-agent-" + props.names[0] : "agents-empty-action"}
              disabled={props.busy}
              onPress={() => {
                if (props.names.length === 1) launch(props.names[0]!);
                else pickerOpen.set(true);
              }}
              hoverStyle={{ backgroundColor: colors.selected }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: space.cozy,
                paddingHorizontal: space.section,
                height: layout.controlMd,
                borderRadius: radius.base,
                backgroundColor: colors.selected,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            >
              <Icon name="plus" size={layout.iconXs} color={colors.foreground} />
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>
                {props.names.length === 1 ? `Start ${props.names[0]}` : "Start agent"}
              </Text>
            </Button>
          </If>
        </View>
      }>
        <Scroll testID="agents-session-list" style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: space.cozy, gap: space.tight }}>
            <Each of={props.sessions} key={(session) => session.id}>
              {(session) => {
                const isSelected = () => props.selected === session().id;
                return (
                  <View
                    class="group"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      paddingRight: space.tight,
                      borderRadius: radius.base,
                      backgroundColor: isSelected() ? colors.selected : "transparent",
                    }}
                  >
                    <Button
                      testID={"agent-session-" + session().id}
                      selected={isSelected()}
                      onPress={() => props.onSelect(session())}
                      hoverStyle={{ backgroundColor: isSelected() ? colors.selected : colors.accent }}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: space.base,
                        paddingHorizontal: space.base,
                        paddingVertical: space.cozy,
                        borderRadius: radius.base,
                      }}
                    >
                      <View
                        testID={"agent-status-" + session().id}
                        style={{
                          width: px(7),
                          height: px(7),
                          borderRadius: px(4),
                          backgroundColor: session().status === "exited" ? colors.muted : colors.success,
                        }}
                      />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: isSelected() ? 600 : 500 }}>
                          {session().agent}
                        </Text>
                        <Text class="truncate" testID={"agent-state-" + session().id} style={{ color: colors.muted, fontSize: fontSize.label }}>
                          {session().command} · {agentStatusText(session())}
                        </Text>
                      </View>
                    </Button>
                    <IconButton
                      testID={"close-agent-" + session().id}
                      onRowHover
                      icon="x"
                      label="End agent session"
                      disabled={props.busy}
                      size={layout.controlXs}
                      iconSize={layout.iconXs}
                      onPress={() => props.onClose(session().id)}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </If>
    </View>
  );
}
