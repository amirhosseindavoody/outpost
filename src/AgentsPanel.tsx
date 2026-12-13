import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { PtySession } from "./TerminalPane";
import { tryParseJsonObject } from "./settings";
import { IconButton } from "./Icon";
import { colors, fontSize, layout, radius, space } from "./theme";

export function configuredAgents(json: string): string[] {
  const { agents } = tryParseJsonObject(json);
  if (!Array.isArray(agents)) return ["Codex", "Claude", "Cursor Agent"];
  return agents.flatMap((agent) => typeof agent?.name === "string" ? [agent.name] : []);
}

export function AgentsPanel(props: {
  names: string[];
  sessions: PtySession[];
  selected: string | null;
  busy: boolean;
  onStart: (name: string) => void;
  onSelect: (session: PtySession) => void;
  onClose: (id: string) => void;
  onRefresh: () => void;
  onSettings: () => void;
}) {
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        height: layout.sidebarHeaderHeight,
        paddingHorizontal: space.section,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>AGENTS</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
          <IconButton testID="refresh-agents" icon="refresh-cw" label="Refresh agents" disabled={props.busy} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onRefresh} />
          <IconButton testID="agents-settings" icon="sliders-horizontal" label="Agent settings" size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onSettings} />
        </View>
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: space.base, gap: space.cozy }}>
          <Each of={props.names} key={(name) => name}>
            {(name) => <Button testID={"start-agent-" + name()} disabled={props.busy} onPress={() => props.onStart(name())}
              style={{ backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.base, paddingVertical: space.cozy }}
              hoverStyle={{ backgroundColor: colors.selected }}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Start {name()}</Text>
            </Button>}
          </Each>
          <Each of={props.sessions} key={(session) => session.id}>
            {(session) => (
              <View style={{ flexDirection: "row", alignItems: "center", paddingRight: space.tight, borderRadius: radius.base, backgroundColor: props.selected === session().id ? colors.selected : colors.elevated }}>
                <Button testID={"agent-session-" + session().id} onPress={() => props.onSelect(session())} style={{ flex: 1, minWidth: 0, paddingHorizontal: space.base, paddingVertical: space.cozy }}>
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{session().agent}</Text>
                  <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>{session().command}</Text>
                </Button>
                <IconButton testID={"close-agent-" + session().id} icon="x" label="End agent session" disabled={props.busy}
                  size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onClose(session().id)} />
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
