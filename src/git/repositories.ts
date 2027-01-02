import { signal } from "nsh";
import { useHost } from "../host";
import type { GitEntry, GitStatusSnapshot } from "../gitTree";
import { t } from "../i18n";
import { git, type Repository } from "./client";

/** How many repositories' files are colored in the explorer, besides the one shown. */
const STATUSES = 8;

/** The repository to show: the one shown before, the workspace's own, or the first. */
export function pickRepository(list: Repository[], shown: string): string {
  const folders = list.map((repository) => repository.folder);
  return folders.includes(shown) ? shown : folders.includes("") ? "" : folders[0] ?? "";
}

export function repositoryName(folder: string): string {
  return folder || t("repositories.workspace");
}

/** The repositories in the workspace, and which one Source Control shows. */
export function createRepositories() {
  const workspaceHost = useHost();
  const list = signal<Repository[]>([]);
  const shown = signal("");
  const elsewhere = signal<GitEntry[]>([]);

  function tellHost() {
    workspaceHost.gitRepositories(list().map((repository) => repository.folder), shown());
  }

  /** Looks for repositories, and at what changed in those not shown. */
  async function load() {
    const { repositories } = await git(workspaceHost, "repositories", {});
    list.set(repositories);
    shown.set(pickRepository(repositories, shown()));
    tellHost();
    const others = repositories.filter((repository) => repository.folder !== shown() && repository.changed).slice(0, STATUSES);
    const statuses = await Promise.all(others.map(async ({ folder }) => {
      const status: GitStatusSnapshot = JSON.parse(await workspaceHost.gitStatus(folder));
      return status.entries;
    }));
    elsewhere.set(statuses.flat());
  }

  return {
    list,
    shown,
    /** Changed files of the other repositories, for the explorer's colors. */
    elsewhere,
    several: () => list().length > 1,
    load,
    show(folder: string) {
      shown.set(folder);
      tellHost();
    },
    reset() {
      list.set([]);
      shown.set("");
      elsewhere.set([]);
      tellHost();
    },
  };
}
