import { Overlay, View, keymap, type JSX } from "nsh";
import { layout, space } from "../theme";
import { PanelFrame, Scrim } from "../ui";
import { px } from "../uiScale";

/** The search in the middle of the window, over everything else. */
export function SearchDialog(props: { onClose: () => void; children?: JSX.Element }) {
  keymap.bind({ escape: props.onClose }, { when: "always", overFocused: true });
  return (
    <Overlay onCancel={props.onClose} style={{ left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", paddingTop: px(68), paddingBottom: px(68), paddingHorizontal: space.group }}>
      <Scrim testID="search-dialog-backdrop" onPress={props.onClose} />
      <PanelFrame testID="search-dialog" width={layout.paletteWidth + 120} maxWidth="100%" elevation="dialog" padding={space.snug}>
        <View style={{ height: px(480) }}>{props.children}</View>
      </PanelFrame>
    </Overlay>
  );
}
