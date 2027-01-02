// The way to the daemon for one workspace of this window. The window keeps
// several workspaces loaded and the native module numbers them, so every
// method of `WorkspaceHost` and `BufferEdits` takes that number first.
// `useHost()` gives the methods of the workspace that a component or a
// creator is set up in, without the number. Only this file may import the two
// modules: a call that names no workspace would go to another one's.
import { context } from "nsh";
import { BufferEdits, WorkspaceHost } from "outpost-native";

/** The methods of a native module without the number they take first. */
type Bound<Module> = {
  [Name in keyof Module]: Module[Name] extends (workspace: number, ...rest: infer Rest) => infer Answer ? (...rest: Rest) => Answer : never;
};

export type Host = Bound<typeof WorkspaceHost> & {
  workspace: number;
  edits: Bound<typeof BufferEdits>;
  /** The workspace is the one on screen. Only that one has the keyboard, and asks the daemon again and again. */
  shown: () => boolean;
};

/** A method that the native module lacks stays undefined, for the code that asks whether it is there. */
function bound<Module extends object>(module: () => Module, workspace: number): Bound<Module> {
  return new Proxy({}, {
    get(_, name) {
      const method = (module() as Record<string | symbol, unknown> | undefined)?.[name];
      return typeof method === "function" ? (...rest: unknown[]) => method(workspace, ...rest) : undefined;
    },
  }) as Bound<Module>;
}

export function hostOf(workspace: number, shown: () => boolean): Host {
  const own: Record<string | symbol, unknown> = { workspace, shown, edits: bound(() => BufferEdits, workspace) };
  const methods = bound(() => WorkspaceHost, workspace);
  return new Proxy(methods as Host, { get: (_, name) => own[name] ?? methods[name as keyof typeof methods] });
}

/** The workspace around a component. Without one, as in a test of a single panel, it is the window's first. */
export const WorkspaceContext = context<Host>(hostOf(1, () => true));

/** The workspace's host. Call it while a component or a creator is set up, and keep the answer: later there is no workspace around. */
export const useHost = (): Host => WorkspaceContext();
