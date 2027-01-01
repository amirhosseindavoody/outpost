// The views that share one sidebar, on top of each other. Each folds to its
// header, a drag of the line between two shares their height out anew, and a
// view that is dragged over one lands above or below it.
import { View, type JSX } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { t } from "../i18n";
import { dragLeft, dragOver, draggedViews, draggingViews, drop, dropPlace, isFolded, setHeights, viewLayout } from "../state/viewPlaces";
import { SECTION_MIN, type View as SidebarView } from "../state/views";
import { DropHighlight } from "../ui/panel";
import { layout } from "../ui/tokens";
import { px } from "../uiScale";

export function ViewStack(props: {
  testID: string;
  /** The views that live here. One that is not `shown` stays alive behind the others. */
  views: SidebarView[];
  shown: (view: SidebarView) => boolean;
  /** The height that suits a view when the user has not set one; null shares what is left. */
  natural: (view: SidebarView) => number | null;
  render: (view: SidebarView) => JSX.Element;
  handleClass: string;
}) {
  const visible = () => props.views.filter(props.shown);
  const height = (view: SidebarView) => {
    if (visible().length < 2) return null;
    if (isFolded(view)) return layout.sidebarHeaderHeight;
    return viewLayout().heights[view] ?? props.natural(view);
  };
  const mark = (view: SidebarView) => {
    const place = dropPlace();
    return place?.kind === "section" && place.view === view && !draggingViews()?.includes(view) ? place : null;
  };
  const over = (view: SidebarView, y: number, tall: number) => ({ kind: "section", view, after: y > tall / 2 } as const);
  return (
    <ResizablePanelGroup
      testID={props.testID}
      axis="vertical"
      handleClass={props.handleClass}
      handleAccessibilityLabel={t("view.resize")}
      onResize={({ sizes }) => {
        const open = visible().map((view, index) => [view, sizes[index]] as const).filter(([view, size]) => size !== undefined && !isFolded(view));
        setHeights(Object.fromEntries(open.map(([view, size]) => [view, Math.round(size!)])));
      }}
      style={{ flex: 1, minHeight: 0 }}
    >
      <Each of={props.views} key={(view) => view}>
        {(view) => (
          <ResizablePanel
            visible={props.shown(view())}
            size={height(view())}
            minSize={visible().length < 2 ? 0 : isFolded(view()) ? layout.sidebarHeaderHeight : px(SECTION_MIN)}
            maxSize={visible().length > 1 && isFolded(view()) ? layout.sidebarHeaderHeight : null}
            fixed={visible().length > 1 && isFolded(view())}
          >
            <View
              testID={"view-section-" + view()}
              canDrop={(value) => draggedViews(value) !== null}
              onDragOver={({ value, y, height: tall }) => dragOver(draggedViews(value)!, over(view(), y, tall))}
              onDragLeave={dragLeft}
              onDrop={({ value, y, height: tall }) => drop(draggedViews(value)!, over(view(), y, tall))}
              style={{ flex: 1, minHeight: 0, overflow: "hidden" }}
            >
              {props.render(view())}
              <If when={mark(view())}>
                <View focusable={false} style={{ position: "absolute", left: 0, right: 0, height: "50%", ...(mark(view())!.after ? { bottom: 0 } : { top: 0 }) }}>
                  <DropHighlight side={null} testID={`view-drop-${mark(view())!.after ? "below" : "above"}-${view()}`} />
                </View>
              </If>
            </View>
          </ResizablePanel>
        )}
      </Each>
    </ResizablePanelGroup>
  );
}
