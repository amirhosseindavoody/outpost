import { Overlay, Scroll, Text, View, keymap, signal } from "nsh";
import { Button, Input } from "nsh/base";
import { askContextExcerptLabel, askContextFileLabel, type AskContext } from "./askContext";
import { Icon, IconButton } from "./Icon";
import { colors, fontSize, layout, radius, space } from "./theme";
import { px } from "./uiScale";

export function AskOverlay(props: {
  context: AskContext;
  names: string[];
  terminalNames: string[];
  busy: boolean;
  structured: boolean;
  answer: string;
  status: string;
  hasSession: boolean;
  onAsk: (name: string, question: string) => void;
  onAskTerminal: (name: string, question: string) => void;
  onOpenSession: () => void;
  onInsert: () => void;
  onConfigure: () => void;
  onClose: () => void;
}) {
  const question = signal("");
  const ready = () => question().trim().length > 0 && !props.busy;
  const excerpt = () => askContextExcerptLabel(props.context);

  function ask(name: string) {
    if (!ready()) return;
    props.onAsk(name, question().trim());
  }

  keymap.bind({ escape: props.onClose }, { when: "always", overFocused: true });

  return (
    <Overlay
      onCancel={props.onClose}
      style={{
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        alignItems: "center",
        paddingTop: px(68),
        paddingHorizontal: space.group,
      }}
    >
      <View
        testID="ask-backdrop"
        focusable={false}
        onPress={props.onClose}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          backgroundColor: "rgba(40, 42, 48, 0.28)",
        }}
      />
      <View
        testID="ask-overlay"
        style={{
          width: layout.paletteWidth,
          maxWidth: "100%",
          backgroundColor: colors.elevated,
          borderRadius: radius.lg,
          borderWidth: 1,
          borderColor: colors.border,
          boxShadow: "0 16px 48px rgba(0, 0, 0, 0.18)",
          overflow: "hidden",
        }}
      >
        <View style={{
          flexDirection: "row",
          alignItems: "center",
          height: px(44),
          paddingHorizontal: space.section,
          gap: space.base,
          borderBottomWidth: 1,
          borderColor: colors.border,
        }}>
          <Icon name="bot" size={layout.icon} color={colors.muted} />
          <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500, flex: 1 }}>Ask</Text>
          <IconButton testID="ask-close" icon="x" label="Close" size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
        </View>
        <View style={{ padding: space.section, gap: space.comfy }}>
          <Text testID="ask-context-file" style={{ color: colors.muted, fontSize: fontSize.sm }}>
            {askContextFileLabel(props.context)}
          </Text>
          <If when={excerpt() !== ""}>
            <Text testID="ask-context-excerpt" style={{ color: colors.foreground, fontSize: fontSize.sm }}>
              {excerpt()}
            </Text>
          </If>
          <Input
            testID="ask-question"
            autoFocus
            value={question()}
            placeholder="Ask about this file…"
            autoCorrect={false}
            onChange={({ value }) => question.set(value)}
            onSubmit={() => { if (props.names[0]) ask(props.names[0]); }}
            style={{
              color: colors.foreground,
              fontSize: fontSize.base,
              backgroundColor: colors.surface,
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: radius.base,
              paddingHorizontal: space.comfy,
              paddingVertical: space.cozy,
            }}
          />
          <Text style={{ color: colors.subtle, fontSize: fontSize.label }}>
            The agent session receives this text.
          </Text>
          <If when={props.names.length > 0} else={
            <Button
              testID="ask-configure"
              onPress={props.onConfigure}
              style={{
                alignSelf: "flex-start",
                paddingHorizontal: space.section,
                paddingVertical: space.cozy,
                borderRadius: radius.base,
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Configure agents</Text>
            </Button>
          }>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.cozy }}>
              <Each of={props.names} key={(name) => name}>
                {(name) => (
                  <Button
                    testID={"ask-agent-" + name()}
                    disabled={!ready()}
                    onPress={() => ask(name())}
                    style={{
                      paddingHorizontal: space.section,
                      paddingVertical: space.cozy,
                      borderRadius: radius.base,
                      backgroundColor: colors.selected,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Ask {name()}</Text>
                  </Button>
                )}
              </Each>
            </View>
          </If>
          <If when={props.structured && props.terminalNames.length > 0}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.cozy }}>
              <Each of={props.terminalNames} key={(name) => name}>
                {(name) => (
                  <Button testID={"ask-terminal-" + name()} disabled={!ready()}
                    onPress={() => props.onAskTerminal(name(), question().trim())}>
                    <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Ask {name()} in terminal</Text>
                  </Button>
                )}
              </Each>
            </View>
          </If>
          <If when={props.hasSession}>
            <Text testID="ask-status" style={{ color: colors.muted, fontSize: fontSize.sm }}>{props.status}</Text>
            <If when={props.answer !== ""}>
              <Scroll style={{ maxHeight: px(180) }}>
                <Text testID="ask-answer" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{props.answer}</Text>
              </Scroll>
            </If>
            <View style={{ flexDirection: "row", gap: space.cozy }}>
              <Button testID="ask-open-session" onPress={props.onOpenSession}>
                <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Open in Agent Manager</Text>
              </Button>
              <Button testID="ask-insert-answer" disabled={!props.answer.trim()} onPress={props.onInsert}>
                <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Insert answer</Text>
              </Button>
            </View>
          </If>
        </View>
      </View>
    </Overlay>
  );
}
