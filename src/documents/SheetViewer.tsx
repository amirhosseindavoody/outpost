// A spreadsheet file: its sheets, and the rows of one, a page at a time.
import { effect, Scroll, signal, View } from "nsh";
import { formatBytes, type FileStat } from "../blocks/fs";
import { errorText, Failure, Grid, Loading, ViewerBar } from "../blocks/viewerParts";
import { t } from "../i18n";
import { Button, colors, space } from "../ui";
import { sheetPage, type SheetPage } from "./ask";
import { useHost } from "../host";

const ROWS = 200;

/** A column's name as spreadsheets write it: A, B, … Z, AA. */
export function columnName(index: number): string {
  let name = "";
  for (let left = index; left >= 0; left = Math.floor(left / 26) - 1) name = String.fromCharCode(65 + (left % 26)) + name;
  return name;
}

export function SheetViewer(props: { path: string; stat: FileStat; onOpenWith?: () => void }) {
  const workspaceHost = useHost();
  const at = signal({ sheet: 0, first: 0 });
  const page = signal<(SheetPage & { first: number }) | null>(null);
  const failure = signal("");
  effect(() => {
    const { sheet, first } = at();
    failure.set("");
    sheetPage(workspaceHost, props.path, sheet, first, ROWS).then((read) => {
      if (at().sheet === sheet && at().first === first) page.set({ ...read, first });
    }, (error) => failure.set(errorText(error)));
  });
  const range = () => {
    const read = page();
    if (!read) return formatBytes(props.stat.size);
    if (read.height === 0) return t("document.emptySheet");
    return t("document.rows", { first: read.first + 1, last: read.first + read.rows.length, rows: read.height });
  };
  return (
    <View testID="sheet-viewer" style={{ flex: 1, minHeight: 0 }}>
      <ViewerBar testID="sheet-viewer-bar" mode="spreadsheet" range={range()} onOpenWith={props.onOpenWith}
        canBack={at().first > 0} canForward={at().first + ROWS < (page()?.height ?? 0)}
        onBack={() => at.set({ ...at(), first: Math.max(0, at().first - ROWS) })} onForward={() => at.set({ ...at(), first: at().first + ROWS })} />
      <If when={!failure()} else={<Failure testID="sheet-viewer-error" text={failure()} />}>
        <If when={page()} else={<Loading testID="sheet-viewer-loading" />}>
          <Grid testID="sheet" columns={Array.from({ length: page()!.width }, (_, index) => columnName(index))} rows={page()!.rows} first={page()!.first + 1} />
          <If when={page()!.sheets.length > 1}>
            <Scroll horizontal style={{ flexGrow: 0, borderTopWidth: 1, borderColor: colors.border }} contentStyle={{ gap: space.tight, padding: space.tight }}>
              <Each of={page()!.sheets.map((name, index) => ({ name, index }))} key={(sheet) => String(sheet.index)}>
                {(sheet) => (
                  <Button testID={"sheet-tab-" + sheet().index} size="sm" variant="ghost" label={sheet().name} selected={at().sheet === sheet().index}
                    onPress={() => at.set({ sheet: sheet().index, first: 0 })} />
                )}
              </Each>
            </Scroll>
          </If>
        </If>
      </If>
    </View>
  );
}
