import { expect, test } from "nsh/test";
import { createPromptNotifications, notificationId, promptButtons, type PromptNotification } from "./promptNotifications";
import type { PendingPrompt } from "./prompts";

const ONCE = { id: "yes", name: "Allow once", kind: "allow_once" };
const ALWAYS = { id: "always", name: "Always allow", kind: "allow_always" };
const NO = { id: "no", name: "Reject", kind: "reject_once" };
const ask = (over: Partial<PendingPrompt> = {}): PendingPrompt => ({
  session: "s1", agent: "Claude Code", session_title: "Tidy up", request_id: "1", title: "Run cargo test", options: [ALWAYS, ONCE, NO], ...over,
});

/** A desktop and a daemon to press against. `claims` is shared by the windows of one computer. */
function desk(claims = new Set<string>(), presses = new Map<string, string>(), place = "local") {
  const state = {
    place: place as string | null, active: false, enabled: true, pending: [] as PendingPrompt[],
    shown: new Map<string, PromptNotification>(), answers: [] as string[], opened: [] as string[], missed: [] as string[],
  };
  const window = createPromptNotifications({
    place: () => state.place,
    active: () => state.active,
    enabled: () => state.enabled,
    title: (prompt) => `${prompt.agent} asks`,
    show: async (notification) => { state.shown.set(notification.id, notification); return true; },
    close: (id) => { state.shown.delete(id); },
    claim: async (id) => !claims.has(id) && Boolean(claims.add(id)),
    release: async (id) => { claims.delete(id); },
    leavePress: async (id, action) => { presses.set(id, action); },
    takePress: async (id) => { const press = presses.get(id); presses.delete(id); return press; },
    list: async () => state.pending,
    answer: async (prompt, option) => {
      state.answers.push(`${prompt.session}/${prompt.request_id}:${option}`);
      state.pending = state.pending.filter((item) => item !== prompt);
    },
    open: (session) => { state.opened.push(session); },
    missed: (reason) => { state.missed.push(reason); },
  });
  return Object.assign(state, { window, sync: () => window.sync(state.pending) });
}

test("the buttons answer for once first, and a request too long to read has none", () => {
  expect(promptButtons(ask()).map((button) => button.id)).toEqual(["yes", "no", "always"]);
  expect(promptButtons(ask({ options: [...ask().options, { id: "never", name: "Never", kind: "reject_always" }] })).length).toBe(3);
  expect(promptButtons(ask({ title: "x".repeat(161) }))).toEqual([]);
  expect(promptButtons(ask({ title: "Run a\nrm -rf b" }))).toEqual([]);
});

test("a request that still waits after a moment shows, and its button answers it", async () => {
  const one = desk();
  one.pending = [ask()];
  await one.sync();
  expect(one.shown.size).toBe(0);
  await one.sync();
  const [note] = [...one.shown.values()];
  expect(note!.title).toBe("Claude Code asks");
  expect(note!.body).toBe("Run cargo test\nTidy up");
  await one.window.pressed(note!.id, "yes");
  expect(one.answers).toEqual(["s1/1:yes"]);
  await one.window.pressed(note!.id, "no");
  expect(one.answers).toEqual(["s1/1:yes"]);
  expect(one.missed).toEqual(["answered"]);
});

test("a press of the notification itself opens the session", async () => {
  const one = desk();
  one.pending = [ask()];
  await one.sync();
  await one.sync();
  await one.window.pressed(notificationId("local", ask()), null);
  expect(one.opened).toEqual(["s1"]);
  expect(one.answers).toEqual([]);
});

test("nothing shows while the user is in the window, or with the setting off", async () => {
  const one = desk();
  one.active = true;
  one.pending = [ask()];
  await one.sync();
  one.active = false;
  await one.sync();
  await one.sync();
  expect(one.shown.size).toBe(0);
  one.enabled = false;
  one.pending = [ask({ request_id: "2" })];
  await one.sync();
  await one.sync();
  expect(one.shown.size).toBe(0);
});

test("an answer from elsewhere, or coming back to the window, takes the notification away", async () => {
  const one = desk();
  one.pending = [ask(), ask({ request_id: "2" })];
  await one.sync();
  await one.sync();
  expect(one.shown.size).toBe(2);
  one.pending = [ask({ request_id: "2" })];
  await one.sync();
  expect(one.shown.size).toBe(1);
  one.active = true;
  await one.sync();
  expect(one.shown.size).toBe(0);
});

test("a request that waits through a lost connection shows again", async () => {
  const one = desk();
  one.pending = [ask()];
  await one.sync();
  await one.sync();
  one.window.clear();
  expect(one.shown.size).toBe(0);
  await one.sync();
  await one.sync();
  expect(one.shown.size).toBe(1);
});

test("a late press never answers another request that got the same number", async () => {
  const one = desk();
  one.pending = [ask()];
  await one.sync();
  await one.sync();
  const [id] = [...one.shown.keys()];
  // The agent ended and started again, and counts from 1.
  one.pending = [ask({ title: "Run rm -rf build" })];
  await one.window.pressed(id!, "yes");
  expect(one.answers).toEqual([]);
  expect(one.missed).toEqual(["answered"]);
});

test("of two windows on a folder one shows the request, and either answers it", async () => {
  const claims = new Set<string>();
  const presses = new Map<string, string>();
  const [one, two] = [desk(claims, presses), desk(claims, presses)];
  one.pending = two.pending = [ask()];
  for (const window of [one, two, one, two]) await window.sync();
  expect([one.shown.size, two.shown.size]).toEqual([1, 0]);
  await two.window.pressed([...one.shown.keys()][0]!, "yes");
  expect(two.answers).toEqual(["s1/1:yes"]);
});

test("a press that the system gives to a window of another folder reaches the right one", async () => {
  const claims = new Set<string>();
  const presses = new Map<string, string>();
  const [one, two] = [desk(claims, presses, "lab:/a"), desk(claims, presses, "lab:/b")];
  one.pending = [ask()];
  two.pending = [ask({ title: "Run make" })];
  await one.sync();
  await one.sync();
  await two.window.pressed([...one.shown.keys()][0]!, "no");
  expect(two.answers).toEqual([]);
  await one.sync();
  expect(one.answers).toEqual(["s1/1:no"]);
});

test("a press that started the app waits for the folder", async () => {
  const one = desk();
  const id = notificationId("local", ask());
  one.place = null;
  await one.window.pressed(id, "yes");
  expect(one.answers).toEqual([]);
  one.place = "local";
  one.pending = [ask()];
  await one.sync();
  expect(one.answers).toEqual(["s1/1:yes"]);
});

test("the same request asked again shows again", async () => {
  const one = desk();
  for (const seen of [true, false, false]) {
    one.active = seen;
    one.pending = [ask()];
    await one.sync();
    await one.sync();
    expect(one.shown.size).toBe(seen ? 0 : 1);
    one.pending = [];
    await one.sync();
    expect(one.shown.size).toBe(0);
  }
});
