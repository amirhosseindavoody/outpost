// A picture of a Markdown page over the whole window, where it can be zoomed
// and moved. Escape, the cross and a press beside it close it.
import { cleanup, Image, keymap, Overlay, Text, View } from "nsh";
import { createZoom, ZoomControls, ZoomPane } from "../blocks/ZoomPane";
import { keepInPane, ZOOM_MARGIN, type Size, type ZoomView } from "../blocks/zoom";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { zoomInstead } from "../state/zoom";
import { colors, fontSize, layout, PanelFrame, Scrim, space } from "../ui";

export type Picture = { uri: string; width: number; height: number; name: string };

/** As large as the pane lets it be, but not so large that its pixels show. */
export function fitLarge(picture: Size, pane: Size, most: number): ZoomView {
  const along = (room: number, length: number) => (room - 2 * ZOOM_MARGIN) / length;
  const scale = Math.max(0.001, Math.min(most, along(pane.width, picture.width), along(pane.height, picture.height)));
  return keepInPane({ scale, x: 0, y: 0, fit: true }, picture, pane);
}

export function PictureOverlay(props: { picture: Picture; onClose: () => void }) {
  const size = () => ({ width: props.picture.width, height: props.picture.height });
  const most = () => /^data:image\/svg/.test(props.picture.uri) ? 4 : 2;
  const zoom = createZoom(size, (picture, pane) => fitLarge(picture, pane, most()));
  cleanup(zoomInstead(zoom));
  keymap.bind({ escape: props.onClose }, { when: "always", overFocused: true });
  return (
    <Overlay onCancel={props.onClose} style={{ left: 0, right: 0, top: 0, bottom: 0, padding: space.broad }}>
      <Scrim testID="picture-backdrop" onPress={props.onClose} />
      <PanelFrame testID="picture-overlay" elevation="dialog" style={{ flex: 1, minHeight: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: layout.controlLg, paddingLeft: space.section, paddingRight: space.snug }}>
          <Text class="truncate" testID="picture-name" style={{ flex: 1, minWidth: 0, color: colors.muted, fontSize: fontSize.sm }}>{props.picture.name}</Text>
          <ZoomControls zoom={zoom} testID="picture" />
          <IconButton testID="picture-close" icon="x" label={t("ui.close")} size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
        </View>
        <ZoomPane zoom={zoom} picture={size()} testID="picture-pane">
          {(shown) => <Image testID="picture-shown" src={props.picture.uri} accessibilityLabel={props.picture.name} style={shown()} />}
        </ZoomPane>
      </PanelFrame>
    </Overlay>
  );
}
