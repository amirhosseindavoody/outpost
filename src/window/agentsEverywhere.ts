// The agent sessions of the other workspaces, as the workspace on screen shows
// them: in its list of sessions, among the activities and in the bar with
// what agents ask.
import { computed } from "nsh";
import { sessionTitle } from "../agents";
import { emptyTranscript } from "../agentTranscript";
import { workspaceRootName, type SessionPlace } from "../agentWork";
import { normalizeTargetString } from "../session";
import { agentActivity, type ActivityItem } from "../state/activity";
import type { AgentView } from "../structuredAgents";
import type { BarPrompt } from "../workspace/Prompts";
import { machineLabel, machineOf, splitTarget } from "./machines";
import type { LoadedWorkspace, Workspaces } from "./workspaces";

const agentItem = (view: AgentView): ActivityItem =>
  ({ id: view.info.id, kind: "agent", title: sessionTitle(view), activity: agentActivity(view.info.status), updatedMs: view.info.updated_ms });

export function createAgentsEverywhere(deps: {
  loaded: Workspaces;
  self: LoadedWorkspace;
  target: () => string | null;
  /** Shows a session in its own workspace. */
  open: (target: string, id: string) => void;
}) {
  const { loaded, open } = deps;

  /** What the lists call a workspace. */
  const place = (target: string): Omit<SessionPlace<AgentView>, "sessions"> => ({
    target,
    name: loaded.saved().find((entry) => normalizeTargetString(entry.target) === normalizeTargetString(target))?.name ?? workspaceRootName(splitTarget(target).path),
    machine: machineOf(target) && machineLabel(machineOf(target)),
  });

  const others = computed((): SessionPlace<AgentView>[] => loaded.roster.entries()
    .filter((entry) => entry.target !== deps.target())
    .map((entry) => ({ ...place(entry.target), sessions: entry.sessions.map((info) => ({ info, transcript: emptyTranscript() })) })));

  return {
    place,
    others,
    open,
    /** What the agents of every workspace do. `own` are the sessions of this one. */
    activity: (own: AgentView[]): ActivityItem[] => [
      ...own.filter((view) => !view.info.side_of).map(agentItem),
      ...others().flatMap(({ target, name, machine, sessions }) => sessions
        .filter((view) => !view.info.side_of)
        .map((view) => ({ ...agentItem(view), message: [name, machine].filter(Boolean).join(" · "), target }))),
    ],
    /** What the agents of the other loaded workspaces ask. */
    questions: (): BarPrompt[] => loaded.others(deps.self).flatMap(({ target, actions }) => {
      const from = actions.prompts();
      return from.all().map((prompt) => ({ prompt, from, place: place(target).name, onOpen: () => open(target, prompt.session) }));
    }),
  };
}
