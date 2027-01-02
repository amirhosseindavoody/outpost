// The pages of a PDF, one under another, in a zoom pane. Only the pages in
// view are drawn, by the daemon, at about the size they have on screen.
import { effect, Image, signal, Text, untracked, View } from "nsh";
import { createZoom, ZoomControls, ZoomPane } from "../blocks/ZoomPane";
import { errorText, Failure, Loading, ViewerBar } from "../blocks/viewerParts";
import { t } from "../i18n";
import { colors, fontSize, space } from "../ui";
import { documentPage, documentPages } from "./ask";
import { drawnWidth, fitWidth, pageRead, pagesInView, stackPages, type PlacedPage } from "./pages";
import { useHost } from "../host";

/** Pictures kept beyond the ones in view, for scrolling back. */
const KEPT = 24;
/** Screens draw up to two pixels a point. */
const DENSITY = 2;

export function PdfPages(props: {
  path: string;
  /** Shows the PDF made of a LaTeX file instead of the file itself. */
  typeset?: boolean;
  /** Changes when the file did, to read it again and keep the place. */
  revision?: number;
  onOpenWith?: () => void;
  children?: unknown;
}) {
  const workspaceHost = useHost();
  const stack = signal(stackPages([]));
  const ready = signal(false);
  const failure = signal("");
  /** Drawn pages by `page@width`, oldest first. */
  const drawn = signal<ReadonlyMap<string, string>>(new Map());
  const zoom = createZoom(() => stack().size, fitWidth);
  let generation = 0;
  let asking = false;

  effect(() => {
    const { path } = props;
    const typeset = props.typeset ?? false;
    void props.revision;
    const now = ++generation;
    documentPages(workspaceHost, path, typeset).then((sizes) => {
      if (now !== generation) return;
      drawn.set(new Map());
      stack.set(stackPages(sizes));
      failure.set("");
      ready.set(true);
    }, (error) => {
      if (now === generation) failure.set(errorText(error));
    });
  });

  const inView = () => ready() && zoom.known() ? pagesInView(stack().pages, zoom.view(), zoom.pane()) : [];
  const key = (page: PlacedPage) => `${page.page}@${drawnWidth(page.width * zoom.view().scale * DENSITY)}`;
  /** The page as last drawn, at the width wanted now or another one until that comes. */
  const picture = (page: PlacedPage) => drawn().get(key(page)) ?? [...drawn()].findLast(([name]) => name.startsWith(`${page.page}@`))?.[1];

  /** Draws the wanted pages one at a time; what scrolled away meanwhile is skipped. */
  async function draw() {
    if (asking) return;
    asking = true;
    try {
      for (;;) {
        const wanted = untracked(() => inView().find((page) => !drawn().has(key(page))));
        if (!wanted) return;
        const name = untracked(() => key(wanted));
        const now = generation;
        const uri = await documentPage(workspaceHost, props.path, wanted.page, Number(name.split("@")[1]), props.typeset ?? false);
        if (now !== generation) continue;
        const next = new Map(untracked(drawn));
        next.set(name, uri);
        for (const old of next.keys()) {
          if (next.size <= KEPT) break;
          next.delete(old);
        }
        drawn.set(next);
      }
    } catch (error) {
      failure.set(errorText(error));
    } finally {
      asking = false;
    }
  }
  effect(() => {
    if (inView().some((page) => !drawn().has(key(page)))) untracked(() => { void draw(); });
  });

  const reading = () => pageRead(stack().pages, zoom.view(), zoom.pane());
  const go = (page: number) => {
    const to = stack().pages[page - 1];
    if (to) zoom.move(0, -to.top * zoom.view().scale - zoom.view().y);
  };

  return (
    <View testID="pdf-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar testID="pdf-viewer-bar" mode="PDF" range={ready() ? t("document.page", { page: reading(), pages: stack().pages.length }) : ""}
        canBack={reading() > 1} canForward={reading() < stack().pages.length} onBack={() => go(reading() - 1)} onForward={() => go(reading() + 1)} onOpenWith={props.onOpenWith}>
        {props.children as never}
        <ZoomControls zoom={zoom} testID="pdf-viewer" />
      </ViewerBar>
      <If when={failure()}>
        <Failure testID="pdf-viewer-error" text={failure()} />
      </If>
      <If when={!ready() && !failure()}>
        <Loading testID="pdf-viewer-loading" />
      </If>
      <If when={ready()}>
        <ZoomPane zoom={zoom} picture={stack().size} testID="pdf-viewer-pane">
          {() => (
            <Each of={inView()} key={(page) => String(page.page)}>
              {(page) => {
                const box = () => {
                  const { scale } = zoom.view();
                  return { left: page().left * scale, top: page().top * scale, width: page().width * scale, height: page().height * scale };
                };
                return (
                  <View testID={"pdf-page-" + page().page} style={{ position: "absolute", ...box(), backgroundColor: "#ffffff", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" }}>
                    <If when={picture(page())} else={<Text style={{ color: "#8a8a8a", fontSize: fontSize.sm, padding: space.base }}>{String(page().page)}</Text>}>
                      <Image src={picture(page())!} accessibilityLabel={t("document.page", { page: page().page, pages: stack().pages.length })} style={{ width: box().width - 2, height: box().height - 2 }} />
                    </If>
                  </View>
                );
              }}
            </Each>
          )}
        </ZoomPane>
      </If>
    </View>
  );
}
