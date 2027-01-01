// Agent sessions as the daemon describes them, and the requests about them
// (crates/outpost-protocol/src/agents.rs). The first requests have functions
// of their own in src/agentClient.ts; a newer one is a row of `AgentRequests`.
import { WorkspaceHost } from "outpost-native";
import type { AgentBackend, AgentSessionInfo } from "../agentTranscript";

/** A value of an option. Its group is the heading the agent lists it under. */
export type AgentChoice = { value: string; name: string; description?: string; group?: string };

/** One thing the agent lets its user choose, such as its mode. */
export type AgentOption = {
  id: string;
  name: string;
  description?: string;
  role: "mode" | "model" | "effort" | "permissions" | "other";
  value: string;
  choices: AgentChoice[];
};

export type AgentCommand = { name: string; description?: string; hint?: string };

export type AgentUsage = { used: number; size: number; cost?: string };

export type AgentAttachment = {
  kind: "file" | "folder" | "image" | "selection" | "changes" | "text";
  name: string;
  path?: string;
  text?: string;
};

export type AgentMessage = { text: string; attachments?: AgentAttachment[] };

export type AgentSignIn = {
  methods: { id: string; name: string; description?: string; command?: string[] }[];
  /** The terminal the sign-in runs in now. */
  terminal?: string;
  error?: string;
};

/** What a connected agent told the daemon about its session. */
export type AgentLive = {
  options?: AgentOption[];
  commands?: AgentCommand[];
  usage?: AgentUsage;
  /** Messages that wait for the running turn to end. */
  queue?: AgentMessage[];
  sign_in?: AgentSignIn;
  images?: boolean;
  sign_out?: boolean;
  draft?: boolean;
};

export type AgentField = {
  id: string;
  title: string;
  description?: string;
  kind: "text" | "number" | "integer" | "toggle" | "choice" | "choices";
  choices?: AgentChoice[];
  default?: unknown;
  required?: boolean;
};

export type AgentAnswer = "accept" | "decline" | "cancel";

/** An agent of the configuration, and whether it can run on the workspace's host. */
export type AgentEntry = {
  name: string;
  command: string;
  backend: AgentBackend;
  models?: string[];
  state: "ready" | "missing" | "installing";
  program?: string;
  /** The program is outpost's own copy. */
  managed?: boolean;
  /** The version outpost would install. */
  install?: string;
  /** The command that installs it, for an agent outpost doesn't. */
  install_command?: string[];
  /** It runs only in a trusted workspace. */
  needs_trust?: boolean;
  error?: string;
};

export type AgentHunk = { id: string; line: number; patch: string };

/** A file with changes of the agent that nobody kept or undid yet. */
export type AgentReviewFile = {
  path: string;
  change: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  hunks: AgentHunk[];
};

type Session = { session: AgentSessionInfo };

type AgentRequests = {
  catalog: { asks: object; answers: { agents: AgentEntry[] } };
  install: { asks: { agent: string }; answers: object };
  remove: { asks: { agent: string }; answers: object };
  install_in_terminal: { asks: { agent: string }; answers: { id: string } };
  /** Connects an agent before its first message, for its modes and models. */
  prepare: { asks: { agent: string; cwd?: string }; answers: Session };
  start: { asks: { agent: string; prepared?: string; model?: string; cwd?: string; message: AgentMessage }; answers: Session };
  /** Queues the message while a turn runs; `now` stops that turn first. */
  send: { asks: { id: string; message: AgentMessage; now?: boolean }; answers: Session };
  unqueue: { asks: { id: string; index: number }; answers: { message: AgentMessage } };
  retry: { asks: { id: string }; answers: Session };
  choose: { asks: { id: string; option: string; value: string }; answers: Session };
  /** A sign-in that runs in a terminal answers with the terminal's id. */
  sign_in: { asks: { id: string; method: string }; answers: { id?: string } };
  sign_out: { asks: { id: string }; answers: object };
  answer: { asks: { id: string; request_id: string; action: AgentAnswer; content?: Record<string, unknown> }; answers: Session };
  hand_over: { asks: { id: string; agent: string }; answers: Session };
  rename: { asks: { id: string; title: string }; answers: Session };
  review: { asks: { id: string }; answers: { files: AgentReviewFile[] } };
  settle: { asks: { id: string; keep: boolean; path?: string; hunk?: string }; answers: { files: AgentReviewFile[] } };
  /** `check` only says which files it would put back. */
  restore: { asks: { id: string; seq: number; check?: boolean }; answers: { files: string[]; skipped: string[] } };
};

export async function askAgents<K extends keyof AgentRequests>(op: K, fields: AgentRequests[K]["asks"]): Promise<AgentRequests[K]["answers"]> {
  return JSON.parse(await WorkspaceHost.agentRequest(JSON.stringify({ op, ...fields })));
}

/** The options a message box shows, by what they are for. */
export function optionOf(live: AgentLive | undefined, role: AgentOption["role"]): AgentOption | undefined {
  return live?.options?.find((option) => option.role === role);
}

export function choiceName(option: AgentOption): string {
  return option.choices.find((choice) => choice.value === option.value)?.name ?? option.value;
}

/** A switch has the values `true` and `false`. */
export function isSwitch(option: AgentOption): boolean {
  return option.choices.length === 2 && option.choices.every((choice) => choice.value === "true" || choice.value === "false");
}
