// The manual's search, its chapter list on a phone, and the mark for the section on screen.
(() => {
  const $ = (selector) => document.querySelector(selector);

  // On a phone the list of chapters starts folded, so that the text is near the top.
  const menu = $(".menu");
  const phone = matchMedia("(max-width: 50rem)");
  const fold = () => { menu.open = !phone.matches; };
  fold();
  phone.addEventListener("change", fold);
  if (!phone.matches) $(".chapters [aria-current]")?.scrollIntoView({ block: "nearest" });

  // The section on screen, in "On this page".
  const links = new Map([...document.querySelectorAll(".contents a")].map((link) => [link.hash.slice(1), link]));
  if (links.size) {
    const headings = [...links.keys()].map((id) => document.getElementById(id));
    let waiting = false;
    const mark = () => {
      waiting = false;
      const end = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
      const current = end ? headings.at(-1) : headings.findLast((heading) => heading.getBoundingClientRect().top < 120);
      for (const [id, link] of links) {
        if (id === current?.id) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      }
    };
    addEventListener("scroll", () => { if (!waiting) { waiting = true; requestAnimationFrame(mark); } }, { passive: true });
    mark();
  }

  // Search: every word must be in the section, the last one as a beginning.
  const input = $("#search");
  const results = $("#results");
  const status = $("#search-status");
  $(".search").hidden = false;
  let sections;
  let selected = 0;

  const plain = (text) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const load = () => {
    sections ??= fetch("search.json").then((answer) => {
      if (!answer.ok) throw new Error(answer.statusText);
      return answer.json();
    }).then((chapters) => chapters.flatMap((chapter) => chapter.sections.map(([anchor, heading, words]) => ({
      url: chapter.page + (anchor ? `#${anchor}` : ""),
      heading: heading || chapter.title,
      chapter: chapter.title,
      words,
      find: { heading: plain(heading), chapter: plain(chapter.title), words: plain(words) },
    }))));
    sections.catch(() => { sections = undefined; });
    return sections;
  };

  const starts = (text, word) => {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])) return true;
    }
    return false;
  };
  const score = ({ find }, words) => {
    let total = 0;
    for (const word of words) {
      if (starts(find.heading, word)) total += 12;
      else if (starts(find.chapter, word)) total += 5;
      else if (starts(find.words, word)) total += 2;
      else if (find.heading.includes(word) || find.words.includes(word)) total += 1;
      else return 0;
    }
    if (!find.heading) total += 2; // the start of a chapter
    const all = words.join(" ");
    if (find.heading.includes(all)) total += 10;
    if (find.words.includes(all)) total += 4;
    return total;
  };

  function line(section, words) {
    const at = Math.max(0, Math.min(...words.map((word) => section.find.words.indexOf(word)).filter((place) => place >= 0), Infinity));
    const from = Number.isFinite(at) && at > 40 ? section.words.indexOf(" ", at - 40) + 1 : 0;
    const text = document.createElement("span");
    const part = `${from ? "… " : ""}${section.words.slice(from, from + 130)}${section.words.length > from + 130 ? " …" : ""}`;
    const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
    part.split(pattern).forEach((piece, index) => {
      if (index % 2) text.append(Object.assign(document.createElement("mark"), { textContent: piece }));
      else text.append(piece);
    });
    return text;
  }

  function close() {
    results.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function choose(index) {
    const items = results.querySelectorAll("a");
    if (!items.length) return;
    selected = (index + items.length) % items.length;
    items.forEach((item, place) => item.setAttribute("aria-selected", String(place === selected)));
    items[selected].scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", items[selected].id);
  }
  async function search() {
    const asked = input.value;
    const words = plain(asked).split(/\s+/).filter(Boolean);
    if (!words.length) { status.textContent = ""; return close(); }
    let found = null;
    try {
      const all = await load();
      found = all.map((section) => [score(section, words), section]).filter(([points]) => points > 0)
        .sort(([a], [b]) => b - a).slice(0, 12).map(([, section]) => section);
    } catch { /* told below */ }
    if (input.value !== asked) return;
    results.replaceChildren();
    if (!found?.length) {
      const text = found ? `No result for “${asked.trim()}”.` : "The search does not work without a connection.";
      results.append(Object.assign(document.createElement("p"), { textContent: text }));
      status.textContent = text;
    } else {
      found.forEach((section, index) => {
        const item = Object.assign(document.createElement("a"), { href: section.url, id: `result-${index}`, tabIndex: -1 });
        item.setAttribute("role", "option");
        const title = document.createElement("b");
        title.textContent = section.heading;
        item.append(title);
        if (section.heading !== section.chapter) item.append(Object.assign(document.createElement("span"), { textContent: section.chapter }));
        item.append(line(section, words));
        item.addEventListener("pointermove", () => { if (selected !== index) choose(index); });
        item.addEventListener("click", close);
        results.append(item);
      });
      status.textContent = found.length === 1 ? "1 result" : `${found.length} results`;
    }
    results.hidden = false;
    input.setAttribute("aria-expanded", "true");
    choose(0);
  }

  input.addEventListener("focus", () => { load().catch(() => {}); if (input.value) search(); });
  input.addEventListener("input", search);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.hidden) search();
      else choose(selected + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter" && !results.hidden) {
      event.preventDefault();
      results.querySelectorAll("a")[selected]?.click();
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (results.hidden) { input.value = ""; input.blur(); } else close();
    }
  });
  addEventListener("pointerdown", (event) => { if (!event.target.closest(".search")) close(); });
  addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.target.closest("input, textarea, [contenteditable]")) return;
    event.preventDefault();
    input.focus();
    input.select();
  });
})();
