// The Vim keys on an editor made of nothing but what they call: the test says
// when the editor's report of a change arrives.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { EditorEdit } from "nsh/base";
import type { FileEditorState } from "../FileEditor";
import { createVimMode, offsetOf } from "../vim/mode";

const PATH = "a.md";

function VimProbe() {
  const files = signal([{ path: PATH, value: "one\ntwo\nthree\n", revision: 0 }]);
  let shown = files()[0]!.value;
  const reports: string[] = [];
  const store = (value: string) => files.set([{ path: PATH, value, revision: files()[0]!.revision + 1 }]);
  const ref = {
    edit(edits: EditorEdit[]) {
      for (const { range, text } of edits) shown = shown.slice(0, offsetOf(shown, range.start)) + text + shown.slice(offsetOf(shown, range.end));
      reports.push(shown);
    },
    setSelections() {}, focus() {},
  };
  const text = signal("");
  const editor = { files, selected: () => PATH, refs: new Map([[PATH, ref]]), selections: () => [], viewReadOnly: () => false } as unknown as FileEditorState;
  const vim = createVimMode({ editor, enabled: () => true, run() {}, open() {}, onError(error) { throw error; } });
  return (
    <View style={{ flex: 1 }}>
      {vim.keys(PATH)}
      <Text testID="focus" onPress={() => vim.focused(PATH)}>focus</Text>
      <Text testID="report" onPress={() => { for (const value of reports.splice(0)) store(value); text.set(shown); vim.focused(PATH); }}>report</Text>
      <Text testID="answer" onPress={() => { store(files()[0]!.value); vim.focused(PATH); }}>answer</Text>
      <Text testID="text">{JSON.stringify(text())}</Text>
    </View>
  );
}

mount(() => <Window id="main"><VimProbe /></Window>);
