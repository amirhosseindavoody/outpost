// What the daemon looks up by name where no language server may run or has an
// answer (crates/outpostd/src/names.rs).
import { t } from "../i18n";

export const byName = (feature: string) => feature === "definition" || feature === "references";

export function locationsTitle(mode: string, server: string | undefined): string {
  if (mode === "implementation") return "Implementations";
  return server === "search by name" ? t("lsp.referencesByName") : "References";
}
