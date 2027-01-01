// What the window shows of agent sessions: the list in the sidebar, and a
// session, or a new one, in the dock.
import { View } from "nsh";
import type { StructuredAgents } from "../structuredAgents";
import { colors } from "../theme";
import { NewSession } from "./NewSession";
import { SessionView, type SessionHost } from "./SessionView";

export { AgentSidebar } from "./Sidebar";
export { agentStatusLabel, sessionTitle } from "./look";
export type { SessionHost } from "./SessionView";

export function AgentChat(props: SessionHost & {
  store: StructuredAgents;
  /** Shows this session whatever the store has selected: a session's own block in the dock. */
  sessionId?: string;
  /** What Close does; the store's list by default. */
  onBack?: () => void;
}) {
  const id = () => props.sessionId ?? (props.store.screen() === "session" ? props.store.selectedId() ?? "" : "");
  const view = () => props.store.views()[id()];
  return (
    <View testID={props.sessionId ? "agent-chat-" + props.sessionId : "agent-chat"} style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <If when={!props.sessionId && props.store.screen() === "new"} else={
        <If when={view()}>
          {() => <SessionView {...props} view={() => view()!} />}
        </If>
      }>
        <NewSession {...props} />
      </If>
    </View>
  );
}
