import { signal, type JSX } from "nsh";
import type { FileLocation } from "../terminal/locations";
import { SearchDialog } from "./SearchDialog";
import { SearchPanel } from "./SearchPanel";
import { createSearch } from "./state";

type SearchHost = Parameters<typeof createSearch>[0];

/** The workspace search and where it shows: the sidebar, or a dialog. */
export function createSearchPlace(host: SearchHost & {
  settings: () => { searchView: "sidebar" | "dialog"; searchResults: "list" | "tree" };
  save: (name: "view" | "results", value: string | undefined) => Promise<void>;
  showSidebar: () => void;
  openFile: (path: string, location: FileLocation) => Promise<unknown>;
}) {
  const dialog = signal(false);
  const search = createSearch({ ...host, onPreviewReplace: (next) => { dialog.set(false); host.onPreviewReplace(next); } });
  const focus = () => search.focus.set(search.focus() + 1);

  function open(withReplace = false) {
    if (withReplace) search.replaceOpen.set(true);
    if (host.settings().searchView === "dialog") {
      dialog.set(true);
      focus();
    } else {
      host.showSidebar();
    }
  }

  /** Moves the search to a dialog or back to the sidebar, from now on. */
  async function place(inDialog = host.settings().searchView !== "dialog") {
    await host.save("view", inDialog ? "dialog" : undefined);
    dialog.set(false);
    open();
  }

  const panel = (inDialog: boolean) => (
    <SearchPanel
      search={search}
      tree={host.settings().searchResults === "tree"}
      onTree={(tree) => { void host.save("results", tree ? "tree" : undefined).catch(host.onError); }}
      dialog={inDialog}
      onDialog={(next) => { void place(next).catch(host.onError); }}
      onOpenMatch={async (location) => {
        if (inDialog) dialog.set(false);
        await host.openFile(location.path, location);
      }}
    />
  );

  return {
    open,
    place,
    focus,
    reset: () => { dialog.set(false); search.reset(); },
    sidebar: (): JSX.Element => <If when={!dialog()}>{panel(false)}</If>,
    overlay: (): JSX.Element => (
      <If when={dialog()}>
        <SearchDialog onClose={() => dialog.set(false)}>{panel(true)}</SearchDialog>
      </If>
    ),
  };
}
