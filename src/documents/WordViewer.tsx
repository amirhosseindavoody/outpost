// A Word document, read by the daemon as Markdown and shown as its preview.
import { effect, signal, Text, View } from "nsh";
import { errorText, Failure, Loading, ViewerBar } from "../blocks/viewerParts";
import { formatBytes, type FileStat } from "../blocks/fs";
import { t } from "../i18n";
import { MarkdownPreview } from "../MarkdownPreview";
import { colors, fontSize, space } from "../ui";
import { wordDocument } from "./ask";
import { useHost } from "../host";

export function WordViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void; onOpenFile: (path: string) => Promise<void>; onError: (failure: unknown) => void }) {
  const workspaceHost = useHost();
  const document = signal<{ markdown: string; left_out: string[] } | null>(null);
  const failure = signal("");
  effect(() => {
    failure.set("");
    wordDocument(workspaceHost, props.path).then((read) => document.set(read), (error) => failure.set(errorText(error)));
  });
  return (
    <View testID="word-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar testID="word-viewer-bar" mode="Word" range={formatBytes(props.stat.size)} onOpenWith={props.onOpenWith} />
      <If when={!failure()} else={<Failure testID="word-viewer-error" text={failure()} />}>
        <If when={document()} else={<Loading testID="word-viewer-loading" />}>
          <If when={document()!.left_out.length > 0}>
            <Text testID="word-viewer-left-out" style={{ paddingHorizontal: space.comfy, paddingBottom: space.snug, color: colors.subtle, fontSize: fontSize.sm }}>
              {t("document.leftOut", { what: document()!.left_out.join(", ") })}
            </Text>
          </If>
          <View style={{ flex: 1, minHeight: 0 }}>
            <MarkdownPreview sized path={props.path} markdown={document()!.markdown} onEdit={() => {}} onOpenFile={props.onOpenFile} onError={props.onError} />
          </View>
        </If>
      </If>
    </View>
  );
}
