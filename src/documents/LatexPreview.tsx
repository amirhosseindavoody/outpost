// The preview of a LaTeX file: it is typeset on the workspace's host when the
// preview opens and each time the file is saved, and what TeX complained
// about shows under the pages.
import { effect, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { errorText, Failure, Loading } from "../blocks/viewerParts";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, space, WorkingDots } from "../ui";
import { typesetDocument, type Typeset } from "./ask";
import { PdfPages } from "./PdfPages";
import { px } from "../uiScale";
import { useHost } from "../host";

const SHOWN = 5;

export function isLatexFile(path: string | null | undefined): boolean {
  return /\.(tex|ltx)$/i.test(path ?? "");
}

export function LatexPreview(props: {
  path: string;
  shown: () => boolean;
  /** The file in the editor, while it is open there. */
  file: () => { revision: number; dirty: boolean } | undefined;
  onOpenLine: (line: number) => void;
}) {
  const workspaceHost = useHost();
  const result = signal<Typeset | null>(null);
  const failure = signal("");
  const running = signal(false);
  const runs = signal(0);
  let again = false;
  let last = -1;

  async function run() {
    if (running()) {
      again = true;
      return;
    }
    running.set(true);
    try {
      const done = await typesetDocument(workspaceHost, props.path);
      result.set(done);
      failure.set("");
      if (done.ok) runs.set(runs() + 1);
    } catch (error) {
      failure.set(errorText(error));
    } finally {
      running.set(false);
    }
    if (again) {
      again = false;
      void run();
    }
  }
  effect(() => {
    const file = props.file();
    if (!props.shown() || (last >= 0 && (!file || file.dirty || file.revision === last))) return;
    last = file?.revision ?? 0;
    void run();
  });

  const messages = () => result()?.messages ?? [];
  return (
    <View testID="latex-preview" style={{ flex: 1, minHeight: 0 }}>
      <If when={failure()}>
        <Failure testID="latex-preview-error" text={failure()} />
      </If>
      <If when={runs() === 0 && running()}>
        <Loading testID="latex-preview-loading" />
      </If>
      <If when={runs() > 0}>
        <PdfPages path={props.path} typeset revision={runs()}>
          <If when={running()} else={<IconButton testID="latex-run" icon="refresh-cw" label={t("document.typeset")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void run(); }} />}>
            <WorkingDots />
          </If>
        </PdfPages>
      </If>
      <If when={messages().length > 0}>
        <View testID="latex-messages" style={{ borderTopWidth: 1, borderColor: colors.border, paddingVertical: space.snug }}>
          <Each of={messages().slice(0, SHOWN)}>
            {(message) => (
              <Button disabled={!message().line} onPress={() => { if (message().line) props.onOpenLine(message().line!); }} accessibilityLabel={message().text}
                style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingHorizontal: space.comfy, paddingVertical: px(2) }}>
                <Icon name={message().error ? "circle-x" : "triangle-alert"} size={layout.iconXs} color={message().error ? colors.destructive : colors.warning} />
                <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.muted, fontSize: fontSize.sm }}>
                  {message().line ? `${message().line}: ${message().text}` : message().text}
                </Text>
              </Button>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
