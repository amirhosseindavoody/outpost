import { View, effect, signal, untracked, type JSX } from "nsh";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { Button, colors, layout, space } from "../ui";
import { takeKeys, zoomPlace } from "../vim/places";
import { fitView, moveBy, stepScale, wheelScale, zoomAt, type Size, type ZoomView } from "./zoom";

/**
 * The zoom of one picture: Ctrl with the wheel or a pinch zooms, the wheel or
 * a drag moves. `fitted` is what fitting means: the whole picture, unless given.
 */
export function createZoom(picture: () => Size, fitted: (picture: Size, pane: Size, current: ZoomView) => ZoomView = fitView) {
  const pane = signal<Size>({ width: 0, height: 0 });
  const view = signal<ZoomView>({ scale: 1, x: 0, y: 0, fit: true });
  const known = () => picture().width > 0 && picture().height > 0 && pane().width > 0;
  effect(() => {
    if (!known()) return;
    const size = picture();
    const room = pane();
    const current = untracked(view);
    view.set(current.fit ? fitted(size, room, current) : moveBy(current, 0, 0, size, room));
  });
  const middle = () => ({ x: pane().width / 2, y: pane().height / 2 });
  const zoom = (scale: number, at = middle()) => {
    if (known()) view.set(zoomAt(view(), scale, at, picture(), pane()));
  };
  return {
    pane,
    view,
    known,
    zoom,
    step: (direction: 1 | -1) => zoom(stepScale(view().scale, direction)),
    fit: () => { if (known()) view.set(fitted(picture(), pane(), view())); },
    move: (x: number, y: number) => { if (known()) view.set(moveBy(view(), x, y, picture(), pane())); },
  };
}

export type Zoom = ReturnType<typeof createZoom>;

/** Out, the scale (which switches between fitted and actual size) and in. */
export function ZoomControls(props: { zoom: Zoom; testID: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.tight }}>
      <IconButton testID={props.testID + "-zoom-out"} icon="minus" label={t("zoom.out")} tooltip={t("zoom.out")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.zoom.step(-1)} />
      <Button testID={props.testID + "-zoom"} size="sm" variant="ghost" label={`${Math.round(props.zoom.view().scale * 100)}%`}
        onPress={() => props.zoom.view().fit && props.zoom.view().scale !== 1 ? props.zoom.zoom(1) : props.zoom.fit()} />
      <IconButton testID={props.testID + "-zoom-in"} icon="plus" label={t("zoom.in")} tooltip={t("zoom.in")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.zoom.step(1)} />
    </View>
  );
}

/** The pane a zoomed picture is in. `children` gets the picture's size on screen. */
export function ZoomPane(props: { zoom: Zoom; picture: Size; testID: string; children: (size: () => Size) => JSX.Element }) {
  let last: { x: number; y: number } | null = null;
  const place = zoomPlace(props.zoom, () => props.picture.height);
  const size = () => ({
    width: Math.max(1, Math.round(props.picture.width * props.zoom.view().scale)),
    height: Math.max(1, Math.round(props.picture.height * props.zoom.view().scale)),
  });
  return (
    <View
      testID={props.testID}
      style={{ flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: colors.accent, cursor: "grab" }}
      onLayout={(e) => props.zoom.pane.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
      onWheel={(e) => {
        const { zoom } = props;
        if (e.modifiers.control || e.modifiers.platform) zoom.zoom(wheelScale(zoom.view().scale, e.delta.y, e.deltaMode), e.position);
        else {
          const lines = e.deltaMode === "lines" ? 48 : 1;
          const side = e.modifiers.shift && !e.delta.x;
          zoom.move(-(side ? e.delta.y : e.delta.x) * lines, side ? 0 : -e.delta.y * lines);
        }
      }}
      onMouseUp={() => takeKeys(place)}
      onPinch={(e) => props.zoom.zoom(props.zoom.view().scale * (1 + e.delta), e.position)}
      onMouseMove={(e) => {
        const held = e.pressedButton === "left" || e.pressedButton === "middle";
        if (held && last) props.zoom.move(e.position.x - last.x, e.position.y - last.y);
        last = held ? e.position : null;
      }}
      onMouseLeave={() => { last = null; }}
    >
      <View style={{ position: "absolute", left: props.zoom.view().x, top: props.zoom.view().y, ...size() }}>
        {props.children(size)}
      </View>
    </View>
  );
}
