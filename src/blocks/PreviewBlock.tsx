// The Markdown preview as a block of its own (`block:preview:<path>`, the
// public block `preview:<path>`). It follows the editor's text while the
// file is open there, so it updates as you type; otherwise it reads the
// file's buffer from the daemon and reads it again each time its tab is
// shown. It fills the `preview` role; `roles.preview` can name a package
// kind instead (see App's openMarkdownPreview).
import { effect, signal, Text, View } from "nsh";
import { useHost } from "../host";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { LiveEditor } from "../markdown/LiveEditor";
import { SizedPage } from "../markdown/pageWidth";
import { MarkdownPreview } from "../MarkdownPreview";
import type { FileLocation } from "../terminal/locations";
import { colors, fontSize, layout, space } from "../theme";

export const PREVIEW_PREFIX = "block:preview:";

/** The dock id of the preview of `path`. */
export function previewBlockId(path: string): string {
  return PREVIEW_PREFIX + path;
}

/** The file a preview's dock id shows, or null for any other dock id. */
export function previewTarget(dockId: string): string | null {
  return dockId.startsWith(PREVIEW_PREFIX) ? dockId.slice(PREVIEW_PREFIX.length) : null;
}

export function PreviewBlock(props: {
  path: string;
  /** The editor's text of the file while it is open there. */
  source: () => string | undefined;
  /** Whether the preview's tab is the one shown, to read the file again. */
  shown: () => boolean;
  fontSize: number;
  onEdit: (next: string) => void;
  onOpenFile: (path: string, location?: FileLocation) => Promise<void>;
  onError: (failure: unknown) => void;
}) {
  const workspaceHost = useHost();
  const loaded = signal<string | null>(null);
  const failure = signal("");
  /** Edited as it looks, in place of only being read. */
  const editing = signal(false);

  async function load() {
    try {
      const snapshot = JSON.parse(await workspaceHost.bufferOpen(props.path)) as { text?: unknown };
      loaded.set(typeof snapshot.text === "string" ? snapshot.text : "");
      failure.set("");
    } catch (error) {
      failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  effect(() => {
    if (props.shown() && props.source() === undefined) void load();
  });

  const text = () => props.source() ?? loaded();

  return (
    <View testID={"block-preview-" + props.path.replace(/[^a-z0-9-]+/gi, "-")} style={{ flex: 1, minHeight: 0 }}>
      {failure() && text() === null ? (
        <View style={{ padding: space.group }}>
          <Text testID="preview-error" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{failure()}</Text>
        </View>
      ) : (
        <>
          <If when={editing()} else={
            <MarkdownPreview sized path={props.path} markdown={text() ?? ""} fontSize={props.fontSize} shown={props.shown()} onEdit={props.onEdit} onOpenFile={props.onOpenFile} onError={props.onError} />
          }>
            <SizedPage>
              {(margin) => (
                <View style={{ flex: 1, minHeight: 0, paddingHorizontal: margin(), backgroundColor: colors.background }}>
                  <LiveEditor path={props.path} text={text() ?? ""} fontSize={props.fontSize} onEdit={props.onEdit} />
                </View>
              )}
            </SizedPage>
          </If>
          <View style={{ position: "absolute", top: space.base, right: space.comfy }}>
            <IconButton testID="preview-edit" icon={editing() ? "eye" : "pencil"} label={t(editing() ? "preview.read" : "preview.edit")} tooltip={t(editing() ? "preview.read" : "preview.edit")}
              size={layout.controlSm} iconSize={layout.iconSm} onPress={() => editing.set(!editing())} />
          </View>
        </>
      )}
    </View>
  );
}
