(function () {
  var root = document.querySelector(".carousel");
  if (!root) return;

  var viewport = root.querySelector(".carousel-viewport");
  var slides = Array.prototype.slice.call(root.querySelectorAll(".carousel-slide"));
  var dots = Array.prototype.slice.call(root.querySelectorAll(".carousel-dot"));
  var prev = root.querySelector(".carousel-prev");
  var next = root.querySelector(".carousel-next");
  var toggle = root.querySelector(".carousel-toggle");
  var live = root.querySelector(".carousel-live");
  var count = slides.length;
  var current = 0;
  var announced = -1;
  var timer = 0;
  var playing = false;
  var hoverPause = false;
  var focusPause = false;
  var reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  var reduce = reduceQuery.matches;
  var fineHoverQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
  var INTERVAL = 6000;
  var pointerId = null;
  var startX = 0;
  var startY = 0;
  var locked = "";
  var suppressClick = false;

  function captionText(index) {
    var node = slides[index].querySelector(".carousel-caption");
    return node ? node.textContent.replace(/\s+/g, " ").trim() : "";
  }

  function linkIn(slide) {
    return slide.querySelector("a");
  }

  function applyState(index, moveFocus) {
    var active = document.activeElement;
    var focusLink = false;
    var focusDot = false;
    if (moveFocus && active) {
      focusLink = slides.some(function (slide) { return slide.contains(active); });
      focusDot = !!(active.classList && active.classList.contains("carousel-dot"));
    }

    slides.forEach(function (slide, i) {
      var link = linkIn(slide);
      if (!link) return;
      if (i === index) link.removeAttribute("tabindex");
      else link.setAttribute("tabindex", "-1");
    });

    dots.forEach(function (dot, i) {
      if (i === index) dot.setAttribute("aria-current", "true");
      else dot.removeAttribute("aria-current");
    });

    if (focusLink) {
      var nextLink = linkIn(slides[index]);
      if (nextLink) nextLink.focus({ preventScroll: true });
    } else if (focusDot && dots[index] !== active) {
      dots[index].focus({ preventScroll: true });
    }

    slides.forEach(function (slide, i) {
      if (i === index) slide.removeAttribute("aria-hidden");
      else slide.setAttribute("aria-hidden", "true");
    });
  }

  function announce(index) {
    if (!live || announced === index) return;
    announced = index;
    live.textContent = "Screenshot " + (index + 1) + " of " + count + ". " + captionText(index);
  }

  function stopTimer() {
    if (timer) {
      window.clearInterval(timer);
      timer = 0;
    }
  }

  function restart() {
    stopTimer();
    if (!playing || hoverPause || focusPause || document.hidden) return;
    timer = window.setInterval(function () {
      go(current + 1, true);
    }, INTERVAL);
  }

  function scrollLeftFor(index) {
    var delta = slides[index].getBoundingClientRect().left - viewport.getBoundingClientRect().left;
    return viewport.scrollLeft + delta;
  }

  function go(index, shouldAnnounce) {
    index = (index % count + count) % count;
    var behavior = reduce ? "auto" : "smooth";
    viewport.scrollTo({ left: scrollLeftFor(index), behavior: behavior });
    current = index;
    applyState(index, true);
    if (shouldAnnounce) announce(index);
    restart();
  }

  function setPlaying(on) {
    playing = on;
    toggle.setAttribute("aria-pressed", on ? "true" : "false");
    toggle.setAttribute("aria-label", on ? "Pause automatic play" : "Play automatic play");
    restart();
  }

  prev.addEventListener("click", function () { go(current - 1, true); });
  next.addEventListener("click", function () { go(current + 1, true); });
  dots.forEach(function (dot, i) {
    dot.addEventListener("click", function () { go(i, true); });
  });
  toggle.addEventListener("click", function () { setPlaying(!playing); });

  root.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (!root.contains(document.activeElement)) return;
    e.preventDefault();
    go(e.key === "ArrowRight" ? current + 1 : current - 1, true);
  });

  if (fineHoverQuery.matches) {
    root.addEventListener("mouseenter", function () {
      hoverPause = true;
      stopTimer();
    });
    root.addEventListener("mouseleave", function () {
      hoverPause = false;
      restart();
    });
  }

  root.addEventListener("focusin", function () {
    focusPause = true;
    stopTimer();
  });
  root.addEventListener("focusout", function (e) {
    if (root.contains(e.relatedTarget)) return;
    focusPause = false;
    restart();
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stopTimer();
    else restart();
  });

  function onReduceChange() {
    reduce = reduceQuery.matches;
    if (reduce) setPlaying(false);
  }
  if (reduceQuery.addEventListener) reduceQuery.addEventListener("change", onReduceChange);
  else if (reduceQuery.addListener) reduceQuery.addListener(onReduceChange);

  viewport.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" || pointerId !== null) return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    locked = "";
    stopTimer();
  });

  viewport.addEventListener("pointermove", function (e) {
    if (e.pointerId !== pointerId) return;
    var dx = e.clientX - startX;
    var dy = e.clientY - startY;
    if (!locked) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      locked = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (locked === "x" && viewport.setPointerCapture) viewport.setPointerCapture(e.pointerId);
    }
    if (locked === "x") e.preventDefault();
  }, { passive: false });

  function endSwipe(e) {
    if (e.pointerId !== pointerId) return;
    var dx = e.clientX - startX;
    var wasX = locked === "x";
    pointerId = null;
    locked = "";
    if (wasX && Math.abs(dx) >= 40) {
      suppressClick = true;
      go(dx < 0 ? current + 1 : current - 1, true);
      return;
    }
    restart();
  }

  document.addEventListener("pointerup", endSwipe);
  document.addEventListener("pointercancel", endSwipe);

  viewport.addEventListener("click", function (e) {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
  }, true);

  window.addEventListener("resize", function () {
    viewport.scrollTo({ left: scrollLeftFor(current), behavior: "auto" });
  });

  slides.forEach(function (slide) {
    var image = slide.querySelector("img");
    if (image) image.draggable = false;
  });

  applyState(0, false);
  setPlaying(!reduce);
})();
