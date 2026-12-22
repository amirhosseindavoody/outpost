// Questions that agent sessions wait on, such as a permission request, as the
// daemon lists them for every window of the workspace. Any window or the CLI
// may answer one; the daemon takes the first answer and refuses the rest.
import { WorkspaceHost } from "outpost-native";

type PromptHost = { promptList?: () => Promise<string> };

export function promptsAvailable(): boolean {
  return typeof (WorkspaceHost as unknown as PromptHost).promptList === "function";
}

export async function listPrompts(): Promise<PendingPrompt[]> {
  return parsePrompts(await (WorkspaceHost as unknown as PromptHost).promptList?.() ?? "[]");
}

export type PromptOption = { id: string; name: string; kind: string };

export type PendingPrompt = {
  session: string;
  agent: string;
  session_title: string;
  request_id: string;
  title: string;
  options: PromptOption[];
};

/** Prompts from the daemon's JSON, dropping anything malformed. */
export function parsePrompts(json: string): PendingPrompt[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: PendingPrompt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const text = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : "");
    if (!text("session") || !text("request_id")) continue;
    const options = Array.isArray(record.options)
      ? (record.options as unknown[]).flatMap((option) => {
          if (!option || typeof option !== "object") return [];
          const value = option as Record<string, unknown>;
          return typeof value.id === "string" && typeof value.name === "string"
            ? [{ id: value.id, name: value.name, kind: typeof value.kind === "string" ? value.kind : "" }]
            : [];
        })
      : [];
    out.push({
      session: text("session"),
      agent: text("agent"),
      session_title: text("session_title"),
      request_id: text("request_id"),
      title: text("title"),
      options,
    });
  }
  return out;
}

export function promptKey(prompt: PendingPrompt): string {
  return `${prompt.session}/${prompt.request_id}`;
}

/** The prompts to show in the window's bar: all but those of the session the
 * window is showing, which asks in its own transcript. */
export function barPrompts(prompts: PendingPrompt[], shownSession: string | null): PendingPrompt[] {
  return prompts.filter((prompt) => prompt.session !== shownSession);
}

/** Whether an answer failed because another window or the CLI answered first. */
export function answeredElsewhere(failure: unknown): boolean {
  const message = failure instanceof Error ? failure.message : String(failure);
  return /no pending permission request/i.test(message);
}
