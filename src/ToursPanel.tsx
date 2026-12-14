import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { MarkdownPreview } from "./MarkdownPreview";
import type { FileLocation } from "./TerminalPane";
import { tourDescriptionIsSimpleMarkdown, type CodeTour } from "./tours";
import { rtlLabel, t } from "./i18n";
import { colors, fontSize, layout, radius, space } from "./theme";

export function ToursPanel(props: {
  tours: CodeTour[];
  activeId: string | null;
  activeStep: number;
  onStart: (id: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onStop: () => void;
  onOpenFile: (path: string, location?: FileLocation) => Promise<void>;
  onError: (failure: unknown) => void;
}) {
  const active = () => props.tours.find((tour) => tour.id === props.activeId) ?? null;
  const stepIndex = () => {
    const tour = active();
    if (!tour) return 0;
    return Math.max(0, Math.min(props.activeStep, tour.steps.length - 1));
  };
  const step = () => active()?.steps[stepIndex()] ?? null;
  const description = () => step()?.description ?? "";

  return (
    <View testID="tours-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{
        height: layout.sidebarHeaderHeight,
        paddingHorizontal: space.section,
        flexDirection: "row",
        alignItems: "center",
        borderBottomWidth: 1,
        borderColor: colors.border,
      }}>
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, ...rtlLabel }}>{t("panel.tours")}</Text>
      </View>
      {active() ? (
        <View style={{ flex: 1, minHeight: 0, padding: space.section, gap: space.base }}>
          <Text testID="tour-step-title" style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>
            {step()?.title || active()!.title}
          </Text>
          <Text testID="tour-step-count" style={{ color: colors.muted, fontSize: fontSize.sm }}>
            {`Step ${stepIndex() + 1} of ${active()!.steps.length}`}
          </Text>
          <View style={{ flex: 1, minHeight: 0 }}>
            {description() ? (
              tourDescriptionIsSimpleMarkdown(description()) ? (
                <MarkdownPreview
                  testID="tour-step-description"
                  path={step()?.file || ".tours/tour.md"}
                  markdown={description()}
                  onEdit={() => {}}
                  onOpenFile={props.onOpenFile}
                  onError={props.onError}
                />
              ) : (
                <Scroll style={{ flex: 1, minHeight: 0 }}>
                  <Text testID="tour-step-description" style={{ color: colors.foreground, fontSize: fontSize.sm }}>
                    {description()}
                  </Text>
                </Scroll>
              )
            ) : null}
          </View>
          <View style={{ flexDirection: "row", gap: space.snug }}>
            <Button
              testID="tour-previous"
              accessibilityLabel="Previous step"
              disabled={stepIndex() === 0}
              onPress={props.onPrevious}
              style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, borderRadius: radius.base, backgroundColor: colors.accent }}
            >
              <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Previous</Text>
            </Button>
            <Button
              testID="tour-next"
              accessibilityLabel="Next step"
              disabled={stepIndex() >= active()!.steps.length - 1}
              onPress={props.onNext}
              style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, borderRadius: radius.base, backgroundColor: colors.selected }}
            >
              <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Next</Text>
            </Button>
            <Button
              testID="tour-stop"
              accessibilityLabel="Stop tour"
              onPress={props.onStop}
              style={{ paddingHorizontal: space.comfy, paddingVertical: space.cozy, borderRadius: radius.base }}
            >
              <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Stop</Text>
            </Button>
          </View>
        </View>
      ) : (
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: space.base, gap: space.snug }}>
            {props.tours.length ? (
              <Each of={props.tours} key={(tour) => tour.id}>
                {(tour, index) => (
                  <Button
                    testID={"tour-start-" + index()}
                    accessibilityLabel={"Start " + tour().title}
                    onPress={() => props.onStart(tour().id)}
                    style={{
                      alignItems: "flex-start",
                      paddingHorizontal: space.base,
                      paddingVertical: space.cozy,
                      borderRadius: radius.md,
                      backgroundColor: colors.accent,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.base }}>{tour().title}</Text>
                    <If when={tour().description}>
                      <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{tour().description}</Text>
                    </If>
                  </Button>
                )}
              </Each>
            ) : (
              <Text testID="tours-empty" style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>
                No tours in .tours or .outpost/tours
              </Text>
            )}
          </View>
        </Scroll>
      )}
    </View>
  );
}
