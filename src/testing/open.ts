// Opens the app, as `open` of nsh/test does, with stand-ins for the native
// module that don't care which workspace asks. The window numbers its
// workspaces and sends the number first; a test of one workspace writes
// `"WorkspaceHost.list": (path) => …` all the same. A test of several puts its
// stand-ins through `numbered`, which leaves them the number.
import { open as openApp, type App } from "nsh/test";

type Options = NonNullable<Parameters<typeof openApp>[1]>;
type StandIn = (...given: never[]) => unknown;

const wantsNumber = new WeakSet<object>();

/** A stand-in that gets the number of the workspace as its first argument. */
export function numbered<Method extends StandIn>(method: Method): Method {
  wantsNumber.add(method);
  return method;
}

/** The folder that each workspace of the window has open, by its number. `open` and `openTarget` are stand-ins that keep it. */
export function openFolders(first: string, host: string | null, entries: unknown) {
  const folders = new Map<number, string>();
  const opened: string[] = [];
  const answer = (workspace: number, root: string) => {
    folders.set(workspace, root);
    return JSON.stringify({ root, host, entries });
  };
  return {
    /** Every target that was connected to, in order. */
    opened,
    at: (workspace: number) => folders.get(workspace) ?? first,
    stubs: {
      "WorkspaceHost.open": numbered((workspace: number) => answer(workspace, first)),
      "WorkspaceHost.openTarget": numbered((workspace: number, target: string) => {
        opened.push(target);
        return answer(workspace, host ? target.slice(target.indexOf(":") + 1) : target);
      }),
    },
  };
}

export function open(entry: string, options: Options = {}): Promise<App> {
  const modules: Options["modules"] = Object.fromEntries(Object.entries(options.modules ?? {}).map(([name, members]) => [
    name,
    name !== "outpost-native" ? members : Object.fromEntries(Object.entries(members).map(([member, value]): [string, typeof value] => [
      member,
      typeof value === "function" && /^(WorkspaceHost|BufferEdits)\./.test(member) && !wantsNumber.has(value)
        ? (_workspace: number, ...given: unknown[]) => value(...given)
        : value,
    ])),
  ]));
  return openApp(entry, options.modules ? { ...options, modules } : options);
}
