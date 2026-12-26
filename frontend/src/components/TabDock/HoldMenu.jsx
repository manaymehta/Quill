import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { MdClose } from 'react-icons/md';
import { motion, animate, AnimatePresence } from 'framer-motion';
import { EASE_IN, EASE_OUT, PILL_FADE, PILL_SPRING } from './dockMotion';
import { useEdgeFade } from './useEdgeFade';
import FadeTitle from './FadeTitle';

// Long-press notes list (phone): lists every open note, since the dock's strip can't show them all
// on a narrow screen.
//
// The list is kept mounted (hidden) and only its `open` prop flips, so the unroll never waits for
// React to mount this subtree, run its layout/effects or attach its ResizeObservers on the first
// frame: on a slow phone those tasks ran longer than several frames, which read as a stutter at
// the start of every open. The hidden list is `inert` + invisible so it takes no taps, focus or
// paint; rows only re-render when the open tabs themselves change (see `rows` below).

// A closing row collapses its height in place and fades, rather than being pulled out of the list:
// that shrank the scroll height by a whole row at once, so when scrolled to the bottom the browser
// clamped the scroll and every row jumped. The negative top margin cancels its gap as it collapses
// (a top margin, so the collapsed row adds nothing to the scroll height).
const LIST_ROW_GAP_PX = 4;
const LIST_ROW_H = 38;
const LIST_ROW_EXIT = {
  height: 0, marginTop: -LIST_ROW_GAP_PX, opacity: 0,
  transition: { default: PILL_SPRING, opacity: PILL_FADE },
};
// The list's height cap (38% of the screen, at most 220px), snapped to whole rows plus half a
// peeking row, so an overflowing list shows a deliberate peek under the bottom fade instead of
// cutting a row at a random point. Uses the nearest fit, so it may exceed the cap by half a row.
const LIST_MAX_PX = 220;
const LIST_MAX_VIEWPORT = 0.38;
const LIST_PAD_Y_PX = 8;  // the card's top/bottom padding, inside the scrolling list (see HoldList)
const LIST_FADE_PX = 12;  // edge fade at the card's edge
const listMaxHeight = (viewportHeight) => {
  const available = Math.min(LIST_MAX_PX, viewportHeight * LIST_MAX_VIEWPORT);
  const pitch = LIST_ROW_H + LIST_ROW_GAP_PX;
  const fullRows = Math.max(1, Math.round((available - LIST_ROW_H / 2) / pitch));
  return fullRows * pitch + LIST_ROW_H / 2 + LIST_PAD_Y_PX; // top padding + rows + half peek
};

// The scrolling list. It spans the glass card edge to edge vertically (its padding lives inside the
// scrolling content), so rows scroll right up to the card's edge and dissolve at it, like content
// under the edge of an iOS sheet. Opens already scrolled so the active note is in view.
const HoldList = ({ open, activeTabId, rowCount, children }) => {
  const listRef = useRef(null);
  const updateFade = useEdgeFade(listRef, 'y', LIST_FADE_PX, rowCount);

  // Before the first paint of each open (the list is already laid out while hidden, so this measures
  // without rebuilding anything): scroll as little as needed to show the active note fully, clear of
  // the edge fades.
  useLayoutEffect(() => {
    if (!open) return;
    const el = listRef.current;
    const row = el.querySelector(`[data-hold-tab-id="${CSS.escape(activeTabId)}"]`);
    if (row) {
      const rowTop = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      const rowBottom = rowTop + row.offsetHeight;
      let target = el.scrollTop;
      if (rowBottom + LIST_FADE_PX > target + el.clientHeight) target = rowBottom + LIST_FADE_PX - el.clientHeight;
      if (rowTop - LIST_FADE_PX < target) target = rowTop - LIST_FADE_PX;
      el.scrollTop = Math.min(Math.max(0, target), el.scrollHeight - el.clientHeight);
    }
    updateFade();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- repositions whenever the popup opens

  return (
    <div
      ref={listRef}
      onScroll={updateFade}
      className="overflow-y-auto flex flex-col [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-y overscroll-contain"
      // maxHeight is read at render (the list mounts once with the dock); the viewport height does
      // not change on phones except for browser chrome, which this ignores on purpose.
      style={{ gap: LIST_ROW_GAP_PX, paddingBlock: LIST_PAD_Y_PX, maxHeight: listMaxHeight(window.innerHeight) }}
    >
      {children}
    </div>
  );
};

// Opening: one unroll at full width from the dock, with no pill stage in front of it. The glass is
// already the full sheet width; its height grows 0 → full in 200 ms while the radius relaxes from
// a full pill end (radius = half height) to the sheet's 24px. The content keeps its final layout
// and is shifted down by the height still missing, then clipped to the same rounded rect as the
// glass — so the list is uncovered from the bottom row up, and text is never scaled or re-wrapped.
const HOLD_UNROLL_S = 0.2;
const HOLD_SHEET_RADIUS = 24;
const HOLD_ROLL_DOWN_S = 0.12; // closing collapse; the fade overlaps its tail
// The content fades with the unroll progress instead of on its own clock: held back until the sheet
// has real height under it, then fully in as the sheet passes 70% of its height. Tying it to the
// shape means a stalled or slow frame can't leave opaque text sitting in a nearly flat sheet.
const HOLD_UNROLL_FADE = [0.18, 0.7];
const contentOpacityForUnroll = (progress) => {
  const t = Math.min(1, Math.max(0, (progress - HOLD_UNROLL_FADE[0]) / (HOLD_UNROLL_FADE[1] - HOLD_UNROLL_FADE[0])));
  return t * t * (3 - 2 * t);
};

// Must be rendered once, always mounted (see HoldMenu): `open` flips between the unroll and the
// roll-down. While closed it is invisible, inert and takes no pointer events; its content stays in
// flow inside this absolutely positioned sheet so its height is still measured for the unroll.
const HoldSheet = ({ open, className = '', onClick, children, ...rest }) => {
  const containerRef = useRef(null);
  const glassRef = useRef(null);
  const contentRef = useRef(null);
  const openAnimationsRef = useRef([]);
  const closeAnimationsRef = useRef([]);
  const shapeRef = useRef({ progress: 0, full: { w: 0, h: 0 } });
  const isOpenRef = useRef(false);
  const renderShape = () => {
    const { progress, full } = shapeRef.current;
    const h = Math.max(0, full.h * progress);
    const r = Math.min(HOLD_SHEET_RADIUS, h / 2);
    const glass = glassRef.current;
    const content = contentRef.current;
    if (!glass || !content) return;
    glass.style.width = '100%';
    glass.style.height = `${h}px`;
    glass.style.left = '0px';
    glass.style.borderRadius = `${r}px`;
    const shift = full.h - h;
    content.style.transform = `translateY(${shift}px)`;
    content.style.clipPath = `inset(0px 0px ${Math.max(0, shift)}px 0px round ${r}px)`;
  };
  const setProgress = (value) => {
    shapeRef.current.progress = value;
    renderShape();
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    const glass = glassRef.current;
    const content = contentRef.current;
    if (!container || !glass || !content) return;

    if (!open) {
      // First render (or effect replay): nothing to animate, it starts hidden. Only a real
      // open → false transition runs the roll-down.
      if (!isOpenRef.current) return;
      isOpenRef.current = false;
      openAnimationsRef.current.forEach((animation) => animation.stop());
      openAnimationsRef.current = [];
      closeAnimationsRef.current.forEach((animation) => animation.stop());
      closeAnimationsRef.current = [];
      // Close from wherever the unroll currently is (normally fully open), so a tap during the opening
      // rolls down from the current height instead of jumping to full size first.
      const from = Math.min(1, Math.max(0, shapeRef.current.progress || 0));
      shapeRef.current = { progress: from, full: { w: container.offsetWidth, h: container.offsetHeight } };
      renderShape();
      const dur = HOLD_ROLL_DOWN_S * Math.max(0.25, from);
      const fadeDur = Math.min(0.06, dur * 0.5);
      const rollDown = animate(from, 0, { duration: dur, ease: EASE_IN, onUpdate: setProgress });
      const fade = animate(content, { opacity: 0 }, { duration: fadeDur, ease: EASE_IN, delay: dur * 0.4 });
      const vanish = animate(glass, { opacity: 0 }, { duration: fadeDur, ease: EASE_IN, delay: dur * 0.6 });
      vanish.then(() => {
        // Reopened mid-close: leave everything to the open effect.
        if (!glassRef.current || !contentRef.current || isOpenRef.current) return;
        glassRef.current.style.height = '0px';
        shapeRef.current.progress = 0;
        container.style.visibility = '';
      });
      closeAnimationsRef.current = [rollDown, fade, vanish];
      return;
    }

    // Opening. Not stopped in a cleanup: React StrictMode (dev) replays mount effects, but this is an
    // update effect (the sheet mounts closed with the dock), and the tweens finish in 200 ms; their
    // callbacks bail out once refs clear. A close stops them explicitly.
    isOpenRef.current = true;
    closeAnimationsRef.current.forEach((animation) => animation.stop());
    closeAnimationsRef.current = [];
    openAnimationsRef.current.forEach((animation) => animation.stop());
    openAnimationsRef.current = [];
    container.style.visibility = 'visible';
    shapeRef.current = { progress: 0, full: { w: container.offsetWidth, h: container.offsetHeight } };
    content.style.opacity = '0';
    renderShape();
    const fadeIn = animate(glass, { opacity: [0, 1] }, { duration: 0.04, ease: EASE_OUT });
    const unroll = animate(0, 1, {
      duration: HOLD_UNROLL_S,
      ease: EASE_OUT,
      onUpdate: (value) => {
        setProgress(value);
        if (contentRef.current) contentRef.current.style.opacity = `${contentOpacityForUnroll(value)}`;
      },
      onComplete: () => {
        // Hand the surface back to plain layout so the sheet can grow with its content later.
        if (!glassRef.current || !contentRef.current) return;
        glass.style.width = '100%';
        glass.style.height = '100%';
        glass.style.left = '0px';
        glass.style.borderRadius = `${HOLD_SHEET_RADIUS}px`;
        contentRef.current.style.clipPath = '';
        contentRef.current.style.transform = '';
        contentRef.current.style.opacity = '1';
      },
    });
    openAnimationsRef.current = [fadeIn, unroll];
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={containerRef}
      data-hold-sheet=""
      data-hold-open={open ? '' : undefined}
      aria-hidden={open ? undefined : true}
      inert={!open}
      // `invisible` is the closed default; the open effect sets inline `visibility: visible` and
      // clears it once the roll-down has finished. Kept out of the style prop so React re-renders
      // while open never reset it.
      className={`invisible ${open ? 'pointer-events-auto' : 'pointer-events-none'} ${className}`}
      onClick={onClick}
      {...rest}
    >
      <div
        ref={glassRef}
        className="dock-glass absolute bottom-0 left-0 border border-white/10 shadow-2xl"
        style={{ height: 0, borderRadius: HOLD_SHEET_RADIUS, opacity: 0 }}
      />
      <div ref={contentRef} className="relative px-2" style={{ opacity: 0 }}>{children}</div>
    </div>
  );
};

// Kept mounted by TabDock (see the top comment). Must not be inside an AnimatePresence: the sheet
// animates its own exit and then hides itself.
const HoldMenu = ({ open, openTabs, activeTabId, onSelect, onClose }) => {
  // Built only when the open tabs (or handlers) change, so toggling `open` does not re-render the
  // rows and run each FadeTitle's overflow read on the opening frame.
  const rows = useMemo(() => (
    <AnimatePresence>
      {openTabs.map((tab) => {
        const isActive = activeTabId === tab._id;
        return (
          <motion.div
            key={tab._id}
            data-hold-tab-id={tab._id}
            exit={LIST_ROW_EXIT}
            onClick={() => onSelect(tab._id)}
            style={{ height: LIST_ROW_H }}
            className={`
              shrink-0 flex items-center justify-between pl-3.5 pr-2 overflow-hidden rounded-full cursor-pointer transition-colors duration-150 select-none
              ${isActive
                ? 'bg-[#f4eadc] text-[#222] shadow-sm font-semibold'
                : 'bg-white/5 hover:bg-white/10 text-stone-200 font-medium'
              }
            `}
          >
            {/* Long titles fade out at their end, like the dock's pills */}
            <FadeTitle className="flex-1 min-w-0 text-xs tracking-wide">
              {tab.title || 'Untitled Note'}
            </FadeTitle>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab._id);
              }}
              // before: an invisible tap area the row's full height and ~40px wide (the ✕ is 24px):
              // a finger aimed at it often landed on the row instead, which picks the note and
              // closes the list
              className={`
                relative before:absolute before:content-[''] before:-inset-x-2 before:-inset-y-[7px]
                ml-1.5 p-1.5 rounded-full shrink-0 flex items-center justify-center transition-colors duration-150
                ${isActive
                  ? 'text-stone-400 hover:text-[#e85d56] active:text-[#e85d56] active:bg-[#e85d56]/10'
                  : 'text-stone-500 hover:text-[#e85d56] active:text-[#e85d56] active:bg-[#e85d56]/15'
                }
              `}
              title="Close tab"
            >
              <MdClose className="text-xs cursor-pointer shrink-0" />
            </button>
          </motion.div>
        );
      })}
    </AnimatePresence>
  ), [openTabs, activeTabId, onSelect, onClose]);

  return (
    // A zero-size anchor in the dock's flex column (like DockToast): the sheet stands on its bottom
    // edge, 8px above the dock (the sheet's mb-2), so hiding it costs no layout change.
    <div className="relative w-0 h-0 shrink-0 pointer-events-none" data-hold-anchor="">
      <HoldSheet
        open={open}
        className="absolute bottom-0 left-1/2 -translate-x-1/2 z-50 w-[min(200px,calc(100vw-2.5rem))] mb-2 text-stone-100 select-none"
        onClick={(e) => e.stopPropagation()}
      >
        <HoldList open={open} activeTabId={activeTabId} rowCount={openTabs.length}>
          {rows}
        </HoldList>
      </HoldSheet>
    </div>
  );
};

export default memo(HoldMenu);
