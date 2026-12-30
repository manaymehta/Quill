import { useEffect, useLayoutEffect, useRef } from 'react';

// While `active`, a press outside (anything `isInside(target)` says no to) calls `onPress` and is
// swallowed whole: it only dismisses, it never also lands on what's under it. That has to happen at
// the very start of the press, not on the click: an editor takes focus — and on a phone opens the
// keyboard — from the touch/press itself, before any click. So:
//   - touch: the touchstart is cancelled (non-passive listener), which stops the focus, the keyboard,
//     and the click the browser would make from it;
//   - mouse / pen: the pointerdown is cancelled, which cancels its mousedown (where an editor places
//     its cursor);
//   - and the click that may still follow is eaten.
// `ignore(event)` lets a press through untouched (e.g. a finger still down from a long press).
export const useOutsidePress = (active, { isInside, onPress, ignore }) => {
  const latest = useRef({ isInside, onPress, ignore });
  useLayoutEffect(() => {
    latest.current = { isInside, onPress, ignore };
  });

  useEffect(() => {
    if (!active) return;
    let swallowClick = false;
    let disposed = false;
    let timer = null;

    function onNextPress(e) {
      if (!swallowClick) return;
      if (e.type === 'pointerdown' && e.pointerType === 'touch') return;
      stopSwallowing();
    }
    function onClick(e) {
      if (!swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
      stopSwallowing();
    }
    function stopSwallowing() {
      swallowClick = false;
      clearTimeout(timer);
      document.removeEventListener('pointerdown', onNextPress, true);
      document.removeEventListener('touchstart', onNextPress, true);
      if (disposed) document.removeEventListener('click', onClick, true);
    }
    function startSwallowing() {
      swallowClick = true;
      clearTimeout(timer);
      timer = setTimeout(stopSwallowing, 600); // no click or next press followed (e.g. it became a drag)
      // A new press starting before any click from the dismissed gesture means that gesture won't
      // click (e.g. a cancelled touchstart suppresses click on Android/iOS); stop swallowing so the
      // new tap isn't eaten within the 600ms window.
      document.addEventListener('pointerdown', onNextPress, true);
      document.addEventListener('touchstart', onNextPress, { capture: true, passive: true });
    }
    const press = (e) => {
      const { isInside: inside, onPress: dismiss, ignore: skip } = latest.current;
      if (skip?.(e) || inside(e.target)) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      startSwallowing();
      dismiss();
    };
    // Touch is handled at touchstart (cancelling a touch pointerdown doesn't stop the focus)
    const onPointerDown = (e) => { if (e.pointerType !== 'touch') press(e); };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('touchstart', press, { capture: true, passive: false });
    document.addEventListener('click', onClick, true);
    return () => {
      disposed = true;
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('touchstart', press, { capture: true });
      // Dismissing re-renders before the press's click arrives: keep the click listener (and the
      // next-press reset listeners) until that click is eaten, a new press starts, or the timer
      // gives up.
      if (!swallowClick) {
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('pointerdown', onNextPress, true);
        document.removeEventListener('touchstart', onNextPress, true);
      }
    };
  }, [active]);
};
