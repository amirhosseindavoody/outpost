// Desktop notifications for permission requests, for when the user works in
// another app. A press can come late, twice, or to another window than the one
// that shows the notification, so nothing is answered from what the
// notification said: the request is looked up again first.
import type { PendingPrompt } from "./prompts";

/** Buttons a notification has at most: desktops leave out more. */
const MAX_BUTTONS = 3;
/** The longest request that gets buttons. Desktops cut a longer text, and
 * nobody should allow what they can't read; a press opens the session. */
const MAX_READABLE = 160;
/** How long another window has to take a press that was meant for it. */
const HAND_OVER_MS = 4000;

export type PromptNotification = { id: string; title: string; body: string; actions: Array<{ id: string; label: string }> };

export type PromptNotificationDeps = {
  /** The host and folder the window shows; null while it is not connected to one. */
  place: () => string | null;
  /** Whether the user is in one of this app's windows. */
  active: () => boolean;
  enabled: () => boolean;
  title: (prompt: PendingPrompt) => string;
  /** Asks for the permission where the system wants that, and says whether the notification shows. */
  show: (notification: PromptNotification) => Promise<boolean>;
  close: (id: string) => void;
  /** Whether this is the first window of the computer to ask about `id`. */
  claim: (id: string) => Promise<boolean>;
  /** Forgets who asked first about `id`: an agent may ask the same again, with the same number. */
  release: (id: string) => Promise<void>;
  leavePress: (id: string, action: string) => Promise<void>;
  takePress: (id: string) => Promise<string | null | undefined>;
  list: () => Promise<PendingPrompt[]>;
  answer: (prompt: PendingPrompt, optionId: string) => Promise<void>;
  open: (session: string) => void;
  /** Says why a press did nothing. */
  missed: (reason: "answered" | "elsewhere") => void;
};

/** A short mark of what a request asks. An agent that starts again counts its
 * requests from the start, so the request's own id is not enough. */
export function askedMark(prompt: PendingPrompt): string {
  let hash = 0x811c9dc5;
  const text = JSON.stringify([prompt.title, prompt.options]);
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash.toString(36);
}

export function notificationId(place: string, prompt: PendingPrompt): string {
  return JSON.stringify([place, prompt.session, prompt.request_id, askedMark(prompt)]);
}

export function placeOf(id: string): string | null {
  try {
    const parsed: unknown = JSON.parse(id);
    return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : null;
  } catch {
    return null;
  }
}

/** The buttons for a request: answers for this once come before those that last. */
export function promptButtons(prompt: PendingPrompt): Array<{ id: string; label: string }> {
  if (prompt.title.length > MAX_READABLE || prompt.title.includes("\n")) return [];
  const rank = (kind: string) => {
    const at = ["allow_once", "reject_once", "allow_always", "reject_always"].indexOf(kind);
    return at < 0 ? 4 : at;
  };
  return prompt.options
    .map((option, index) => ({ option, index }))
    .filter(({ option }) => option.id && option.name)
    .sort((a, b) => rank(a.option.kind) - rank(b.option.kind) || a.index - b.index)
    .slice(0, MAX_BUTTONS)
    .map(({ option }) => ({ id: option.id, label: option.name }));
}

export function createPromptNotifications(deps: PromptNotificationDeps) {
  /** Requests seen once, which get a notification when they still wait the next time. */
  const waiting = new Set<string>();
  /** Requests that need no notification any more. */
  const settled = new Set<string>();
  /** Requests that this window claimed to show. After a lost connection it shows them again. */
  const mine = new Set<string>();
  /** The notifications this window has on the desktop. */
  const shown = new Set<string>();
  let busy = false;
  /** Presses that came before the window had a folder open. */
  let early: Array<{ id: string; action: string | null }> = [];

  async function announce(id: string, prompt: PendingPrompt) {
    if (!mine.has(id) && !await deps.claim(id)) return;
    mine.add(id);
    const took = await deps.show({
      id,
      title: deps.title(prompt),
      body: prompt.session_title && prompt.session_title !== prompt.title ? `${prompt.title}\n${prompt.session_title}` : prompt.title,
      actions: promptButtons(prompt),
    });
    if (took) shown.add(id);
  }

  /** The user pressed a notification, or its button `action`. */
  async function pressed(id: string, action: string | null) {
    const place = deps.place();
    if (!place) {
      early.push({ id, action });
      return;
    }
    if (placeOf(id) !== place) {
      await deps.leavePress(id, action ?? "");
      setTimeout(() => {
        void deps.takePress(id).then((left) => { if (left !== null && left !== undefined) deps.missed("elsewhere"); }, () => {});
      }, HAND_OVER_MS);
      return;
    }
    const prompt = (await deps.list()).find((item) => notificationId(place, item) === id);
    shown.delete(id);
    if (!prompt) {
      deps.missed("answered");
      return;
    }
    if (action !== null && prompt.options.some((option) => option.id === action)) await deps.answer(prompt, action);
    else deps.open(prompt.session);
  }

  /** Brings the desktop in line with the requests that wait now. */
  async function sync(prompts: PendingPrompt[]) {
    const place = deps.place();
    if (!place || busy) return;
    busy = true;
    try {
      await bring(place, prompts);
    } finally {
      busy = false;
    }
  }

  async function bring(place: string, prompts: PendingPrompt[]) {
    for (const { id, action } of early.splice(0)) await pressed(id, action);
    const now = new Map(prompts.map((prompt) => [notificationId(place, prompt), prompt]));
    for (const id of [...shown]) {
      const left = await deps.takePress(id);
      if (left !== null && left !== undefined) await pressed(id, left || null);
      // Back in the window, the bar or the session asks.
      if (shown.has(id) && (!now.has(id) || deps.active() || !deps.enabled())) {
        shown.delete(id);
        deps.close(id);
      }
    }
    for (const id of new Set([...waiting, ...settled, ...mine])) {
      if (now.has(id)) continue;
      for (const set of [waiting, settled, mine]) set.delete(id);
      await deps.release(id);
    }
    for (const [id, prompt] of now) {
      if (settled.has(id)) continue;
      if (deps.active()) {
        settled.add(id);
        // So that another window, which nobody looks at, stays quiet too.
        await deps.claim(id);
      } else if (!deps.enabled()) {
        settled.add(id);
      } else if (!waiting.has(id)) {
        waiting.add(id);
      } else {
        settled.add(id);
        await announce(id, prompt);
      }
    }
  }

  /** Takes this window's notifications off the desktop. */
  function clear() {
    for (const id of shown) deps.close(id);
    shown.clear();
    waiting.clear();
    settled.clear();
  }

  return { sync, pressed, clear };
}

export type PromptNotifications = ReturnType<typeof createPromptNotifications>;
