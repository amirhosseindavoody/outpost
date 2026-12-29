// The large files open in tabs (LargeFile.tsx), by their tab's path.
import { signal } from "nsh";
import { openLargeFile, type LargeFile } from "../LargeFile";

export function createLargeFiles(onError: (error: unknown) => void) {
  const open = signal<Readonly<Record<string, LargeFile>>>({});

  function take(tab: string) {
    const { [tab]: file, ...rest } = open();
    if (file) open.set(rest);
    return file;
  }

  return {
    of: (tab: string | null): LargeFile | undefined => (tab ? open()[tab] : undefined),
    dirty: (tab: string) => open()[tab]?.info().dirty === true,
    all: () => Object.values(open()),
    async open(tab: string, path: string) {
      if (open()[tab]) return;
      const file = await openLargeFile(path, onError);
      open.set({ ...open(), [tab]: file });
    },
    /** Unsaved edits stay in the daemon's journal, which offers them the next time. */
    close(tab: string) {
      void take(tab)?.close().catch(onError);
    },
    closeAll() {
      for (const tab of Object.keys(open())) void take(tab)?.close().catch(onError);
    },
  };
}
