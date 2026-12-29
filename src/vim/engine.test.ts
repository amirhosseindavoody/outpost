import { expect, test } from "nsh/test";
import { createShared, createVim, difference, type Shared } from "./engine";

/**
 * Presses keys on a text with the caret at `|` and gives back the text with
 * the caret in it. `<Esc>`, `<CR>`, `<BS>`, `<C-r>` and `<lt>` are keys; what
 * is typed in insert mode goes in as the editor would put it.
 */
function vim(start: string, keys: string, shared: Shared = createShared(), clipboard = "") {
  const at = start.indexOf("|");
  const text = start.replace("|", "");
  let copied = clipboard;
  const engine = createVim({ shared, clipboard: () => copied, view: () => ({ first: 0, last: 9 }), indent: () => "  ", readOnly: () => false });
  engine.sync({ text, anchor: at, caret: at });
  engine.reset();
  const names: Record<string, string> = { Esc: "Escape", CR: "Enter", BS: "Backspace", lt: "<", Tab: "Tab", Space: " ", Del: "Delete" };
  const actions = [];
  // The editor's own copy, for insert mode.
  let own: { text: string; caret: number } | null = null;
  for (const [token] of keys.matchAll(/<[^<>\s]+>|[\s\S]/g)) {
    const key = token.length > 2 && token.startsWith("<") ? names[token.slice(1, -1)] ?? token.slice(1, -1) : token;
    const state = engine.state();
    if (state.mode === "insert" && !state.prompt) {
      own ??= { text: state.text, caret: state.caret };
      if (key === "Escape") {
        engine.escape(own);
        own = null;
      } else if (key === "Backspace") own = { text: own.text.slice(0, own.caret - 1) + own.text.slice(own.caret), caret: own.caret - 1 };
      else {
        const ch = key === "Enter" ? "\n" : key === "Tab" ? "\t" : key;
        own = { text: own.text.slice(0, own.caret) + ch + own.text.slice(own.caret), caret: own.caret + 1 };
      }
    } else engine.press(key);
    for (const action of engine.takeActions()) {
      actions.push(action);
      if (action.do === "copy") copied = action.text;
    }
  }
  const state = engine.state();
  const shown = own ?? state;
  return { text: shown.text.slice(0, shown.caret) + "|" + shown.text.slice(shown.caret), state, actions, copied, shared };
}
const after = (start: string, keys: string) => vim(start, keys).text;

/** Each case: the text before, the keys, the text after. */
function cases(list: [string, string, string][]) {
  for (const [start, keys, end] of list) expect(`${keys}: ${after(start, keys)}`).toBe(`${keys}: ${end}`);
}

test("motions", () => {
  cases([
    ["|one two", "w", "one |two"], ["|one, two", "w", "one|, two"], ["|one, two", "W", "one, |two"], ["|one two", "e", "on|e two"], ["one t|wo", "b", "one |two"],
    ["one t|wo", "ge", "on|e two"], ["|abc", "$", "ab|c"], ["  a|bc", "^", "  |abc"], ["  a|bc", "0", "|  abc"], ["|a b c d", "3w", "a b c |d"],
    ["|one\ntwo", "j", "one\n|two"], ["on|e\nx\nfour", "jj", "one\nx\nfo|ur"], ["one|\n\ntwo", "$jj", "one\n\ntw|o"], ["one\ntw|o", "gg", "|one\ntwo"], ["|a\nb\nc", "G", "a\nb\n|c"],
    ["|a\nb\nc\n", "G", "a\nb\n|c\n"], ["|a\nb\nc", "2G", "a\n|b\nc"], ["|f(a, b)", "%", "f(a, b|)"], ["f(a, b|)", "%", "f|(a, b)"], ["|a.b.c", "f.", "a|.b.c"], ["|a.b.c", "f.;", "a.b|.c"],
    ["|a.b.c", "t.;", "a.|b.c"], ["a.b.|c", "F.,", "a.b|.c"], ["|a\nb\n\nc", "}", "a\nb\n|\nc"], ["a\n\nb\n|c", "{", "a\n|\nb\nc"], ["|abc", "2|", "a|bc"], ["|x\n\ny", "w", "x\n|\ny"],
  ]);
});

test("deleting, changing and copying", () => {
  cases([
    ["|one two", "dw", "|two"], ["one |two\nx", "dw", "one| \nx"], ["|one two three", "d2w", "|three"], ["|one two three", "2dw", "|three"], ["one |two", "db", "|two"], ["|one two", "de", "| two"],
    ["a|bc", "x", "a|c"], ["ab|c", "x", "a|b"], ["ab|c", "X", "a|c"], ["|abc", "2x", "|c"], ["a\n|b\nc", "dd", "a\n|c"], ["a\n|b", "dd", "|a"], ["a|\nb\nc", "2dd", "|c"], ["a\n|b\nc", "dk", "|c"], ["|a\nb\nc", "dj", "|c"],
    ["a|bc", "D", "|a"], ["one |two", "cwx<Esc>", "one |x"], ["|one two", "cwx<Esc>", "|x two"], ["|a b", "cwxy<Esc>", "x|y b"], ["  a|b\nc", "ccx<Esc>", "  |x\nc"], ["  a|b\nc", "Sx<Esc>", "  |x\nc"], ["ab|cd", "Cx<Esc>", "ab|x"],
    ["ab|cd", "sx<Esc>", "ab|xd"], ["|one\ntwo", "yyp", "one\n|one\ntwo"], ["|one\ntwo", "yyjp", "one\ntwo\n|one"], ["one\n|two", "yyP", "one\n|two\ntwo"], ["|one two", "ywP", "one| one two"], ["|ab", "xp", "b|a"], ["|a\nb", "ddp", "b\n|a"],
    ["|x", "yl3p", "xxx|x"], ["|a b", "dG", "|"], ["f(|a, b)", "di(", "f(|)"], ["f(a|, b)", "da(", "|f"], ["x = \"a|b\";", "ci\"n<Esc>", "x = \"|n\";"], ["|x = \"ab\";", "di\"", "x = \"|\";"], ["one t|wo three", "diw", "one | three"],
    ["one t|wo three", "daw", "one |three"], ["one t|wo", "daw", "on|e"], ["fn {\n  a|;\n  b;\n}", "di{", "fn {\n|}"], ["<b>x|y</b>", "dit", "<b>|</b>"], ["a <b>x|y</b> c", "dat", "a | c"], ["a\nb|\n\nc", "dap", "|c"],
    ["a|bc", "~", "aB|c"], ["|abc def", "gUw", "|ABC def"], ["|ABC", "guu", "|abc"], ["|aBc", "g~~", "|AbC"], ["|one\n  two", "J", "one| two"], ["|one\n  two\nx", "3J", "one two| x"], ["|one\ntwo", "gJ", "one|two"],
    ["|abc", "rx", "|xbc"], ["|abc", "2rx", "x|xc"], ["|abc", "Rxy<Esc>", "x|yc"], ["|abc", "Rxy<BS><Esc>", "|xbc"], ["|abc", "dfc", "|"], ["|abc", "dtc", "|c"], ["|a 7 b", "<C-a>", "a |8 b"], ["|x -1", "5<C-x>", "x -|6"], ["|v09", "<C-a>", "v1|0"],
  ]);
});

test("typing", () => {
  cases([
    ["a|b", "ix<Esc>", "a|xb"], ["a|b", "ax<Esc>", "ab|x"], ["  a|b", "Ix<Esc>", "  |xab"], ["|ab", "Ax<Esc>", "ab|x"], ["  a|b", "ox<Esc>", "  ab\n  |x"], ["  a|b", "Ox<Esc>", "  |x\n  ab"], ["|", "3iab<Esc>", "ababa|b"],
    ["fn {|", "ox<Esc>", "fn {\n  |x"], ["|ab", "Ax<Esc>0iy<Esc>", "|yabx"], ["|a b", "Ax<CR>y<Esc>", "a bx\n|y"],
  ]);
});

test("repeating, macros and undoing", () => {
  cases([
    ["|a b c d", "dw.", "|c d"], ["|a b c d", "dw2.", "|d"], ["|one two", "cwx<Esc>w.", "x |x"], ["|a\nb\nc", "A;<Esc>j.j.", "a;\nb;\nc|;"], ["|a\nb\nc\nd", "dd2.", "|d"], ["|abc", "xu", "|abc"], ["|abc", "xxuu<C-r>", "|bc"],
    ["|abc", "ihello <Esc>u", "|abc"], ["|abc", "xix<Esc>uu", "|abc"], ["|1\n2\n3", "qaA,<Esc>jq2@a", "1,\n2,\n3|,"], ["|1\n2\n3\n4", "qaA,<Esc>jq@a@@", "1,\n2,\n3,\n|4"], ["|a.b.c", "f.r-;.", "a-b|-c"],
    ["|ab cd ef", "vlxw.", " | ef"],
  ]);
});

test("visual mode", () => {
  cases([
    ["|abcd", "vld", "|cd"], ["a|bcd", "vlohd", "|d"], ["|a\nb\nc", "Vjd", "|c"], ["|a\nb", "Vyp", "a\n|a\nb"], ["|abc", "vlcx<Esc>", "|xc"], ["|one two", "viwUw", "ONE |two"], ["|a\nb", "V>", "  |a\nb"], ["|a\nb", "Vj2>", "    |a\n    b"], ["    |a", "V<lt>", "  |a"],
    ["|a\nb\nc", "VjJ", "a| b\nc"], ["|one two", "vex", "| two"], ["|abc", "vly$p", "abca|b"], ["|ab cd", "wyiwbviwp", "c|d cd"], ["|abc", "vlrx", "|xxc"], ["f(a|b)", "vi(d", "f(|)"],
    ["|abc\nabc", "l<C-v>jd", "a|c\nac"], ["|abc\nabc", "l<C-v>jIx<Esc>", "a|xbc\naxbc"], ["|abc\nabc", "l<C-v>jAx<Esc>", "ab|xc\nabxc"],
    ["|abc\nabc", "l<C-v>jcx<Esc>", "a|xc\naxc"], ["|a\nabc", "<C-v>j$A;<Esc>", "a|;\nabc;"], ["|ab\ncd", "<C-v>jy$p", "ab|a\ncdc"], ["|abc\nd\nabc", "ll<C-v>jjIx<Esc>", "ab|xc\nd\nabxc"],
  ]);
});

test("registers and the clipboard", () => {
  cases([
    ["|one two", "\"aywA \"<Esc>\"ap", "one two \"one| "], ["|a\nb\nc", "\"add\"Add\"ap", "c\n|a\nb"], ["|ab c", "yiww\"_dwP", "aba|b "],
  ]);
  expect(vim("|a b", "\"+yw").copied).toBe("a ");
  expect(vim("|x", "\"+p", createShared(), "clip").text).toBe("xcli|p");
  // What was copied by line stays a line through the clipboard.
  expect(vim("|a\nb", "\"+yyj\"+p").text).toBe("a\nb\n|a");
  expect(vim("|a b c", "ywdwdw\"0P").text).toBe("a| c");
});

test("searching", () => {
  cases([
    ["|one two one", "/one<CR>", "one two |one"], ["|a b a b", "/b<CR>n", "a b a |b"], ["a b a |b", "?a<CR>", "a b |a b"], ["|foo food foo", "*", "foo food |foo"], ["foo food |foo", "#", "|foo food foo"], ["|a b", "/B<CR>", "|a b"], ["|a b c", "d/c<CR>", "|a b c"],
    ["|x1 x2", "/x\\d$<CR>", "x1 |x2"],
  ]);
  expect(vim("|a b", "/zz<CR>").state.message).toBe("Not found: zz");
});

test("the command line", () => {
  cases([
    ["|a a\na", ":s/a/b/<CR>", "|b a\na"], ["|a a\na", ":%s/a/b/g<CR>", "b b\n|b"], ["|ab", ":s/\\(a\\)b/\\1c&/<CR>", "|acab"], ["|ab", ":s/\\v(a)(b)/\\2\\u\\1/<CR>", "|bA"], ["|a\nb\nc", ":2<CR>", "a\n|b\nc"], ["|a\nb\nc", ":2,3d<CR>", "|a"],
    ["|a\nb\nc", ":$<CR>", "a\nb\n|c"], ["|a1\nb\na2", ":g/a/d<CR>", "|b"], ["|a1\nb\na2", ":v/a/d<CR>", "a1\n|a2"], ["|b\na\nc", ":sort<CR>", "|a\nb\nc"], ["|b\na\n", ":sort!<CR>", "|b\na\n"], ["|a\nb\nc", ":m$<CR>", "b\nc\n|a"], ["a\nb\n|c", ":m0<CR>", "|c\na\nb"],
    ["|a\nb", ":t.<CR>", "a\n|a\nb"], ["|a\nb\nc", "Vj:s/$/;/<CR>", "a;\n|b;\nc"], ["|a\nb", ":%norm A;<CR>", "a;\nb|;"], ["|a\nb\nab", ":g/a/s/a/x/<CR>", "x\nb\n|xb"], ["|a b\na b", ":s/a/c/<CR>j:&&<CR>", "c b\n|c b"], ["|abc", "x:u<CR>", "|abc"],
  ]);
  expect(vim("|a", ":w<CR>").actions).toEqual([{ do: "run", command: "save" }]);
  expect(vim("|a", ":wq<CR>").actions).toEqual([{ do: "run", command: "saveClose" }]);
  expect(vim("|a", ":e src/a.ts<CR>").actions).toEqual([{ do: "open", path: "src/a.ts" }]);
  expect(vim("|a", ":nope<CR>").state.message).toBe("Not a command: nope");
});

test("marks, the window's commands, and modes", () => {
  cases([["|a\nb\nc", "jmaggd'a", "|c"], ["|a b\nc", "wmxj`x", "a |b\nc"], ["|a\nb\nc", "G''", "|a\nb\nc"], ["|abc", "d<Esc>x", "|bc"], ["|abc", "dqx", "|bc"]]);
  expect(vim("|a", "gdzzgcc").actions).toEqual([{ do: "run", command: "definition" }, { do: "scroll", to: "center" }, { do: "comment", from: 0, to: 1 }]);
  expect(vim("|abc", "v").state.mode).toBe("visual");
  expect(vim("|abc", "vl").state.selection).toEqual({ anchor: 0, head: 2 });
  expect(vim("a|bc", "vh").state.selection).toEqual({ anchor: 2, head: 0 });
  expect(vim("|abc\nd", "V").state.selection).toEqual({ anchor: 0, head: 3 });
  expect(vim("|abc", "2d").state.pending).toBe("2d");
  expect(vim("|abc", "qa").state.recording).toBe("a");
});

test("the one difference between two texts", () => {
  expect(difference("abc", "abxc")).toEqual({ start: 2, removed: 0, text: "x" });
  expect(difference("aa", "aaa", 1)).toEqual({ start: 1, removed: 0, text: "a" });
  expect(difference("abc", "c")).toEqual({ start: 0, removed: 2, text: "" });
});
