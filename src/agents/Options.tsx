// What the agent lets its user choose, in the message box: its mode, and its
// model with everything about how it works.
import { Scroll, Text, View, signal } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { Icon } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../theme";
import { Appear, hint, popoverStyle, Switch } from "../ui";
import { px } from "../uiScale";
import { chip } from "./look";
import { choiceName, isSwitch, type AgentLive, type AgentOption } from "./protocol";

/** More choices than this get a box to filter them. */
const FILTER_FROM = 9;

/** The options each chip opens: the mode alone, and the rest with the model. */
export function optionGroups(live: AgentLive | undefined): { mode: AgentOption[]; model: AgentOption[] } {
  const options = (live?.options ?? []).filter((option) => option.choices.length > 1 || option.role === "model");
  const mode = options.filter((option) => option.role === "mode" || option.role === "permissions");
  const order = ["model", "effort", "other"];
  const model = options.filter((option) => order.includes(option.role)).sort((left, right) => order.indexOf(left.role) - order.indexOf(right.role));
  return { mode, model };
}

/** A chip that names the first option's value, and opens all of `options`. */
export function OptionChip(props: { testID: string; options: AgentOption[]; disabled?: boolean; onChoose: (option: string, value: string) => void }) {
  const open = signal(false);
  const main = () => props.options[0];
  /** A choice that stops the agent asking before it acts. */
  const unguarded = () => props.options.some((option) => (option.role === "permissions" || option.role === "mode") && /allow.?all|bypass|yolo|danger|full.?access|autopilot/i.test(isSwitch(option) ? (option.value === "true" ? option.id : "") : option.value + choiceName(option)));
  // The effort reads with the model it belongs to.
  const beside = () => props.options.find((option) => option.role === "effort" && option !== main());
  return (
    <If when={main()}>
      {(first) => (
        <Popover
          open={open()}
          onOpenChange={(event) => open.set(event.open)}
          placement="top"
          align="start"
          offset={px(6)}
          margin={px(8)}
          popupStyle={popoverStyle({ padding: space.snug, gap: 0, width: px(280), maxHeight: px(380) })}
          trigger={
            <Button testID={props.testID} disabled={props.disabled} accessibilityLabel={`${first().name}: ${choiceName(first())}`} tooltip={hint(first().name)} hoverStyle={{ backgroundColor: colors.accent }} style={chip()}>
              <If when={unguarded()}><Icon testID="agent-unguarded" name="shield-alert" size={layout.iconXs} color={colors.warning} /></If>
              <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm, flexShrink: 1 }}>{choiceName(first())}</Text>
              <If when={beside()}>{(effort) => <Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{choiceName(effort())}</Text>}</If>
              <Icon name="chevron-down" size={px(10)} color={colors.subtle} />
            </Button>
          }
        >
          <Appear enter="fadeInUp" style={{ flexShrink: 1, minHeight: 0 }}>
            <Scroll style={{ maxHeight: px(370) }}>
              <View>
                <Each of={props.options} key={(option) => option.id}>
                  {(option, index) => (
                    <View style={index() > 0 ? { borderTopWidth: 1, borderColor: colors.border, marginTop: space.snug, paddingTop: space.snug } : undefined}>
                      <OptionChoices option={option()} titled={props.options.length > 1} onChoose={(value) => {
                        if (index() === 0) open.set(false);
                        if (value !== option().value) props.onChoose(option().id, value);
                      }} />
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </Appear>
        </Popover>
      )}
    </If>
  );
}

function OptionChoices(props: { option: AgentOption; titled: boolean; onChoose: (value: string) => void }) {
  const filter = signal("");
  const option = () => props.option;
  const shown = () => {
    const needle = filter().trim().toLowerCase();
    return option().choices.filter((choice) => !needle || choice.name.toLowerCase().includes(needle) || choice.value.toLowerCase().includes(needle));
  };
  // The agent's headings, each over its first choice.
  const heading = (index: number) => {
    const group = shown()[index]?.group;
    return group && group !== shown()[index - 1]?.group ? group : "";
  };
  return (
    <If when={isSwitch(option())} else={
      <View>
        <If when={option().choices.length >= FILTER_FROM}>
          <Input testID={"agent-option-filter-" + option().id} autoFocus value={filter()} placeholder={t("agent.option.filter")} autoCorrect={false} onChange={({ value }) => filter.set(value)}
            style={{ color: colors.foreground, fontSize: fontSize.sm, backgroundColor: "transparent", paddingHorizontal: space.base, height: layout.controlMd }} />
        </If>
        <If when={props.titled && option().choices.length < FILTER_FROM}>
          <Text style={{ color: colors.subtle, fontSize: fontSize.label, paddingHorizontal: space.base, paddingVertical: space.snug }}>{option().name}</Text>
        </If>
        <Each of={shown()} key={(choice) => choice.value}>
          {(choice, index) => (
            <View>
              <If when={heading(index())}>
                {(text) => <Text style={{ color: colors.subtle, fontSize: fontSize.label, paddingHorizontal: space.base, paddingVertical: space.snug }}>{text()}</Text>}
              </If>
              <Button testID={`agent-option-${option().id}-${choice().value}`} selected={choice().value === option().value} onPress={() => props.onChoose(choice().value)}
                hoverStyle={{ backgroundColor: colors.accent }}
                style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.base, paddingVertical: space.cozy, borderRadius: radius.md }}>
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{choice().name}</Text>
                  <If when={choice().description}>{(text) => <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{text()}</Text>}</If>
                </View>
                <If when={choice().value === option().value}><Icon name="check" size={layout.iconXs} color={colors.primary} /></If>
              </Button>
            </View>
          )}
        </Each>
      </View>
    }>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.base, paddingVertical: space.cozy }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{option().name}</Text>
          <If when={option().description}>{(text) => <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{text()}</Text>}</If>
        </View>
        <Switch testID={"agent-option-" + option().id} label={option().name} checked={option().value === "true"} onChange={(on) => props.onChoose(on ? "true" : "false")} />
      </View>
    </If>
  );
}
