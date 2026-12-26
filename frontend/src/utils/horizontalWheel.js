const LINE_PX = 16;       // Firefox line-mode wheel delta -> px
const PAGE_TURNS = 1;     // page-mode wheel delta -> one strip width
const NOTCH_MIN = 40;     // smaller deltas are continuous trackpad input (followed 1:1)
const GLIDE_MS = 32;      // easing time constant: 95% settled in ~3x = ~95 ms
const MAX_FRAME_MS = 50;  // cap dt so a backgrounded tab doesn't jump on return
const SETTLE_PX = 0.35;

// Vertical mouse-wheel turns scroll a horizontal strip sideways. Notched wheels glide to their
// target with a short ease-out (so each step starts on the next frame and settles in ~100 ms),
// while small trackpad deltas apply directly so they track the fingers. Horizontal-dominant
// gestures (trackpads, tilt wheels) are left to the browser's native scrolling. While the strip
// can scroll horizontally it claims the wheel, including at either end, so the editor/chat/page
// behind does not start scrolling underneath the pointer.
export const attachHorizontalWheel = (el, { onWheelStart } = {}) => {
  let raf = null;
  let target = 0;
  let current = 0;
  let lastTime = 0;

  const stop = () => {
    if (raf !== null) {
      cancelAnimationFrame(raf);
      raf = null;
    }
  };

  const step = (now) => {
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    target = Math.max(0, Math.min(maxScroll, target));
    const dt = Math.min(Math.max(now - lastTime, 0), MAX_FRAME_MS);
    lastTime = now;
    current += (target - current) * (1 - Math.exp(-dt / GLIDE_MS));
    if (Math.abs(target - current) <= SETTLE_PX) {
      el.scrollLeft = target;
      raf = null;
      return;
    }
    el.scrollLeft = current;
    raf = requestAnimationFrame(step);
  };

  const start = () => {
    if (raf !== null) return;
    current = el.scrollLeft;
    lastTime = performance.now();
    raf = requestAnimationFrame(step);
  };

  const onWheel = (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) {
      // A horizontal gesture takes over from any wheel glide still settling.
      if (Math.abs(e.deltaX) > 0) stop();
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 0) return;
    e.preventDefault();
    onWheelStart?.();

    const delta = e.deltaMode === 1
      ? e.deltaY * LINE_PX
      : e.deltaMode === 2
        ? e.deltaY * el.clientWidth * PAGE_TURNS
        : e.deltaY;
    if (raf === null && Math.abs(delta) < NOTCH_MIN) {
      el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
      return;
    }
    const base = raf !== null ? target : el.scrollLeft;
    const next = Math.max(0, Math.min(maxScroll, base + delta));
    if (raf === null && next === base) return; // already at that end: swallow without a cycle
    target = next;
    start();
  };

  el.addEventListener('wheel', onWheel, { passive: false });
  return {
    stop,
    destroy() {
      stop();
      el.removeEventListener('wheel', onWheel);
    },
  };
};
