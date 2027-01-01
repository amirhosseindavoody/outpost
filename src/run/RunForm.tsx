import { Overlay, Text, View, keymap, signal, type JSX } from "nsh";
import { Input } from "nsh/base";
import { rtlLabel, t } from "../i18n";
import { colors, fontSize, layout, space, styles } from "../theme";
import { Button, ButtonRow, PanelFrame, Scrim } from "../ui";
import { parseEnvLines } from "./commands";
import type { RunDraft } from "./runs";
import { px } from "../uiScale";

/** The form for a run configuration: its name, command, folder and variables. */
export function RunForm(props: { draft: RunDraft; onSave: (draft: RunDraft) => Promise<void>; onClose: () => void }) {
  const title = signal(props.draft.title);
  const command = signal(props.draft.command);
  const cwd = signal(props.draft.cwd ?? "");
  const env = signal(Object.entries(props.draft.env ?? {}).map(([name, value]) => `${name}=${value}`).join("\n"));
  const failure = signal("");
  const busy = signal(false);
  const ready = () => Boolean(title().trim() && command().trim()) && !busy();

  async function save() {
    if (!ready()) return;
    const variables = parseEnvLines(env());
    if (variables.wrong.length) {
      failure.set(t("run.wrongVariable", { line: variables.wrong[0]! }));
      return;
    }
    busy.set(true);
    try {
      const draft: RunDraft = { id: props.draft.id, title: title().trim(), command: command().trim() };
      if (cwd().trim()) draft.cwd = cwd().trim();
      if (Object.keys(variables.env).length) draft.env = variables.env;
      await props.onSave(draft);
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    } finally {
      busy.set(false);
    }
  }

  keymap.bind({ escape: props.onClose }, { when: "always", overFocused: true });

  const field = (label: string, input: JSX.Element) => (
    <View style={{ gap: space.snug }}>
      <Text style={{ color: colors.muted, fontSize: fontSize.label, ...rtlLabel }}>{label}</Text>
      {input}
    </View>
  );

  return (
    <Overlay onCancel={props.onClose} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", paddingTop: px(68), paddingHorizontal: space.group }}>
      <Scrim testID="run-form-backdrop" onPress={props.onClose} />
      <PanelFrame testID="run-form" width={layout.paletteWidth - 120} maxWidth="100%" elevation="dialog" padding={space.section}>
        <View style={{ gap: space.comfy }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600, ...rtlLabel }}>{props.draft.id ? t("run.change") : t("run.new")}</Text>
          {field(t("run.name"), <Input testID="run-title" autoFocus value={title()} placeholder={t("run.nameHint")} onChange={({ value }) => title.set(value)} onSubmit={() => { void save(); }} style={styles.compactInput} />)}
          {field(t("run.command"), <Input testID="run-command" value={command()} placeholder="npm run dev" autoCorrect={false} autoCapitalize="none" onChange={({ value }) => command.set(value)} onSubmit={() => { void save(); }} style={styles.compactInput} />)}
          {field(t("run.folder"), <Input testID="run-cwd" value={cwd()} placeholder={t("run.folderHint")} autoCorrect={false} autoCapitalize="none" onChange={({ value }) => cwd.set(value)} onSubmit={() => { void save(); }} style={styles.compactInput} />)}
          {field(t("run.variables"), <Input testID="run-env" multiline value={env()} placeholder={"PORT=8080\nDEBUG=1"} autoCorrect={false} autoCapitalize="none" onChange={({ value }) => env.set(value)} style={{ ...styles.compactInput, height: px(64) }} />)}
          <If when={failure()}>
            <Text testID="run-failure" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{failure()}</Text>
          </If>
          <ButtonRow>
            <Button testID="run-cancel" label={t("dialog.cancel")} onPress={props.onClose} />
            <Button testID="run-save" variant="primary" label={t("menu.save")} disabled={!ready()} onPress={() => { void save(); }} />
          </ButtonRow>
        </View>
      </PanelFrame>
    </Overlay>
  );
}
