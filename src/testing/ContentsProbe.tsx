// The list of a Markdown file's headings, with how often it read the file.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { MarkdownContents } from "../markdown/Contents";

const section = (index: number) => `## Part ${index}\n\nText\n\n`;

function ContentsProbe() {
  const text = signal("# All\n" + Array.from({ length: 20 }, (_, index) => section(index)).join(""));
  const line = signal(1);
  const jumped = signal(0);
  let reads = 0;
  const shown = signal(0);
  return (
    <View style={{ flex: 1 }}>
      <MarkdownContents text={(reads++, text())} line={line()} onJump={jumped.set} />
      <Text testID="down" onPress={() => line.set(line() + 1)}>down</Text>
      <Text testID="above" onPress={() => text.set("New\n" + text())}>above</Text>
      <Text testID="count" onPress={() => shown.set(reads)}>count</Text>
      <Text testID="state">{`line ${line()}, read ${shown()}, jumped ${jumped()}`}</Text>
    </View>
  );
}

mount(() => <Window id="main"><ContentsProbe /></Window>);
