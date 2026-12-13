import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { PtySession } from "./TerminalPane";
import { tryParseJsonObject } from "./settings";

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
    <Scroll style={{ flex: 1 }}>
      <View style={{ padding: 10, gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <Button onPress={props.onRefresh} disabled={props.busy}><Text style={{ color: "#8be0c2" }}>Refresh</Text></Button>
          <Button onPress={props.onSettings}><Text style={{ color: "#8be0c2" }}>Agent settings</Text></Button>
        </View>
        <Each of={props.names} key={(name) => name}>
          {(name) => <Button testID={"start-agent-" + name()} disabled={props.busy} onPress={() => props.onStart(name())}
            style={{ backgroundColor: "#263d3c", borderRadius: 4, padding: 7 }}>
            <Text style={{ color: "#eaf0f6" }}>Start {name()}</Text>
          </Button>}
        </Each>
        <Each of={props.sessions} key={(session) => session.id}>
          {(session) => (
            <View style={{ flexDirection: "row", borderRadius: 4, backgroundColor: props.selected === session().id ? "#263d3c" : "#191f28" }}>
              <Button testID={"agent-session-" + session().id} onPress={() => props.onSelect(session())} style={{ flex: 1, padding: 8 }}>
                <Text style={{ color: "#eaf0f6" }}>{session().agent}</Text>
                <Text class="truncate" style={{ color: "#a4b3c4", fontSize: 11 }}>{session().command}</Text>
              </Button>
              <Button testID={"close-agent-" + session().id} accessibilityLabel="End agent session" disabled={props.busy}
                onPress={() => props.onClose(session().id)} style={{ padding: 8 }}>
                <Text style={{ color: "#8be0c2" }}>×</Text>
              </Button>
            </View>
          )}
        </Each>
      </View>
    </Scroll>
  );
}
