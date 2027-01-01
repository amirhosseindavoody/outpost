// What SSH asks on the way to a host: whether a new host's key is right, a
// password, a key's passphrase or a one-time code.
import { cleanup, keymap, Overlay, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SshQuestions } from "outpost-native";
import { rtlLabel, t } from "../i18n";
import { colors, font, fontSize, space, styles } from "../theme";
import { Button, ButtonRow, PanelFrame, Scrim } from "../ui";
import { px } from "../uiScale";

export type SshQuestion = {
  id: number;
  /** The host as the user named it. */
  host: string;
  kind: "host" | "password" | "passphrase" | "other";
  /** Whose key or password it is, in SSH's words; the key's file; or all that was asked. */
  name: string;
  /** The answer before this one was wrong. */
  again: boolean;
  key?: string;
  fingerprint?: string;
};

export function createSshQuestions(onError: (failure: unknown) => void) {
  const question = signal<SshQuestion | null>(null);
  let over = false;

  async function listen() {
    let shown = 0;
    while (!over) {
      const told = await SshQuestions.next(shown);
      if (over) return;
      const next: SshQuestion | null = told ? JSON.parse(told) : null;
      if ((next?.id ?? 0) === shown) continue;
      shown = next?.id ?? 0;
      question.set(next);
    }
  }

  // Before the first connection, which else fails where it would ask.
  if (typeof SshQuestions?.start === "function" && SshQuestions.start()) {
    cleanup(() => { over = true; });
    void listen().catch(onError);
  }

  return {
    question,
    /** Without an answer the connection is given up. */
    answer(asked: SshQuestion, text: string | null) {
      if (question()?.id === asked.id) question.set(null);
      SshQuestions.answer(asked.id, text);
    },
  };
}

/** Whether a connection failed because the user gave it up. */
export const canceledConnection = (failure: unknown) =>
  (failure instanceof Error ? failure.message : String(failure)).includes("the connection was canceled");

export function SshQuestionDialog(props: { question: SshQuestion; onAnswer: (text: string | null) => void }) {
  const asked = props.question;
  const text = signal("");
  const cancel = () => props.onAnswer(null);
  const connect = () => props.onAnswer(asked.kind === "host" ? "yes" : text());
  keymap.bind({ escape: cancel }, { when: "always", overFocused: true });

  const title = () => {
    if (asked.kind === "host") return t("ssh.host.title", { host: asked.host });
    if (asked.kind === "password") return t("ssh.password.title", { name: asked.name });
    if (asked.kind === "passphrase") return t("ssh.passphrase.title");
    return t("ssh.other.title", { host: asked.host });
  };
  const line = (content: string, testID?: string) => (
    <Text testID={testID} style={{ color: colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{content}</Text>
  );

  return (
    <Overlay onCancel={cancel} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: space.group }}>
      <Scrim testID="ssh-question-backdrop" />
      <PanelFrame testID="ssh-question" width={px(460)} maxWidth="100%" elevation="dialog" padding={space.section}>
        <View style={{ gap: space.comfy }}>
          <Text testID="ssh-question-title" style={{ color: colors.foreground, fontSize: fontSize.lg, fontWeight: 600, ...rtlLabel }}>{title()}</Text>
          <If when={asked.kind === "host"} else={
            <View style={{ gap: space.base }}>
              <If when={asked.kind === "passphrase" || asked.kind === "other"}>{line(asked.name, "ssh-question-name")}</If>
              <If when={asked.again}>
                <Text testID="ssh-question-again" style={{ color: colors.destructive, fontSize: fontSize.sm, ...rtlLabel }}>{t("ssh.again")}</Text>
              </If>
              <Input testID="ssh-question-input" autoFocus masked value={text()} accessibilityLabel={title()}
                autoCorrect={false} autoCapitalize="none"
                onChange={({ value }) => text.set(value)} onSubmit={connect} style={styles.compactInput} />
              <If when={asked.kind !== "other"}>{line(t("ssh.kept"))}</If>
            </View>
          }>
            <View style={{ gap: space.base }}>
              {line(t("ssh.host.about"))}
              <View selectable style={{ gap: space.snug, padding: space.comfy, borderRadius: styles.compactInput.borderRadius, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
                {line(t("ssh.host.key", { key: asked.key ?? "", name: asked.name }))}
                <Text testID="ssh-question-fingerprint" style={{ color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono }}>{asked.fingerprint}</Text>
              </View>
            </View>
          </If>
          <ButtonRow>
            <Button testID="ssh-question-cancel" variant="ghost" label={t("dialog.cancel")} onPress={cancel} />
            <Button testID="ssh-question-connect" variant="primary" label={t("ssh.connect")} onPress={connect} />
          </ButtonRow>
        </View>
      </PanelFrame>
    </Overlay>
  );
}
