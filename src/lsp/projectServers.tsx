import { Text, View, effect, signal } from "nsh";
import { ask as askDaemon } from "../daemon";
import { Icon } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, space } from "../theme";
import { Button } from "../ui";
import { useHost } from "../host";

export type Selection = {
  state: "none" | "asking" | "allowed" | "refused";
  choices: Array<{ language: string; servers: string[] }>;
  problems: string[];
};

/** "python: pyright-langserver; go: the project's own". */
export function choiceText(selection: Selection): string {
  return selection.choices
    .map(({ language, servers }) => `${language}: ${servers.map((name) => name === "environment" ? t("servers.own") : name).join(", ")}`)
    .join("; ");
}

/** The language servers the project's settings pick, and whether the person allows them. */
export function createProjectServers(host: {
  /** Changes with the workspace, its trust and its settings; null while there is nothing to ask. */
  version: () => string | null;
  notify: (message: string) => void;
  onError: (error: unknown) => void;
}) {
  const workspaceHost = useHost();
  const selection = signal<Selection | null>(null);
  let told = "";

  async function ask(answer: boolean | null, cancelled = () => false) {
    const { selection: reply } = await askDaemon(workspaceHost, "lsp_select", { answer });
    if (cancelled()) return;
    selection.set(reply);
    const problems = reply.problems.join(". ");
    if (problems && problems !== told) host.notify(problems);
    told = problems;
  }

  effect(() => {
    if (host.version() === null) {
      selection.set(null);
      return;
    }
    let cancelled = false;
    ask(null, () => cancelled).catch(() => {
      // Older settings or a lost connection: the usual servers go on.
    });
    return () => { cancelled = true; };
  });

  return {
    selection,
    asking: () => selection()?.state === "asking",
    answer: (allowed: boolean) => { ask(allowed).catch(host.onError); },
  };
}

/** The question under the title bar: use the servers this project picks? */
export function ProjectServersBar(props: { servers: ReturnType<typeof createProjectServers> }) {
  return (
    <If when={props.servers.asking()}>
      <View testID="project-servers" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.group, paddingVertical: space.cozy, gap: space.comfy, backgroundColor: colors.primaryBg, borderBottomWidth: 1, borderColor: colors.border }}>
        <Icon name="braces" size={layout.iconSm} color={colors.primary} />
        <Text testID="project-servers-text" class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>
          {t("servers.ask", { choice: choiceText(props.servers.selection()!) })}
        </Text>
        <Button testID="project-servers-allow" size="sm" variant="primary" label={t("servers.use")} onPress={() => props.servers.answer(true)} />
        <Button testID="project-servers-refuse" size="sm" variant="secondary" label={t("servers.keep")} onPress={() => props.servers.answer(false)} />
      </View>
    </If>
  );
}
