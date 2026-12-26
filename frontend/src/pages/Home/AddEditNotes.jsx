import { memo, useEffect, useLayoutEffect, useState, useCallback, useRef, lazy, Suspense } from 'react'
import { MdAdd, MdClose, MdRefresh, MdKeyboardArrowDown, MdCheckBoxOutlineBlank, MdViewSidebar, MdOutlineFolder, MdOpenInFull, MdCloseFullscreen, MdOutlineLink, MdMoreHoriz, MdCheck } from 'react-icons/md'
import { FaWandMagicSparkles, FaTag } from 'react-icons/fa6'
import { RiSparkling2Fill } from 'react-icons/ri'
import { LuUndo2, LuRedo2 } from 'react-icons/lu'
import axiosInstance from '../../utils/axiosInstance';
import MoveToPicker from '../../components/Cards/MoveToPicker';
import { useQueryClient } from '@tanstack/react-query';
import { useFoldersQuery, QUERY_KEYS } from '../../hooks/useNotesQuery';
import { findCachedNote } from '../../hooks/useNoteMutations';
import { useToastStore } from '../../store/useToastStore';
import { editorRegistry } from '../../utils/editorRegistry';
import { generateObjectId } from '../../utils/objectId';
import { noteIndexingFailed } from '../../utils/noteIndexing';
import { useKeyboardTop } from '../../utils/virtualKeyboard';
import { useTabsStore } from '../../store/useTabsStore';
import { useUIStore } from '../../store/useUIStore';
import FadeTitle from '../../components/TabDock/FadeTitle';
import { EDITOR_CARD_STYLE, EDITOR_TOOLBAR_H_PX, EDITOR_TOOLBAR_INSET_PX, EDITOR_TOOLBAR_LABEL_CLASS, EDITOR_TOOLBAR_COUNT_CLASS, EDITOR_TOOLBAR_COMPACT_PX, EDITOR_TOOLBAR_ICON_PX } from '../../components/Editor/editorChrome';
import { DOCK_METRICS, DOCK_MOBILE_QUERY } from '../../components/TabDock/dockMetrics';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useHorizontalWheel } from '../../hooks/useHorizontalWheel';
import { BELOW_TABLET_QUERY } from '../../constants/breakpoints';
import { LiveMarkdownEditor, ReadOnlyMarkdown } from '../../components/Editor/markdownEditorLoader';

// Only shown while reviewing an agent's edit, so it loads when first needed
const AgentDiffView = lazy(() => import('../../components/Editor/AgentDiffView'));

// "Apply & save" from the agent chat marks a tab pendingSave; the editor runs
// its normal save once when it opens. Claimed per tab + revision so React
// StrictMode's double effects can't save twice.
const claimedAgentSaves = new Set();

// The agent strip's controls: exactly the Folder chip (its fill, border, shadow, height, regular-weight
// grey label, lighter icon). The view you're on is the same chip pressed: its hover shade, dark text.
const AGENT_CHIP = 'flex items-center h-(--chip-h) rounded-full border border-[#e0d2bf] shadow-sm text-xs md:text-sm font-sans font-normal transition-colors duration-200 cursor-pointer';
const AGENT_CHIP_OFF = 'bg-[#ebe0d3] hover:bg-[#e4d7c8] text-stone-500 hover:text-[#333]';
const AGENT_CHIP_ON = 'bg-[#e4d7c8] text-[#333]';

// While the text area's chunk loads (markdownEditorLoader): the note's text as plain text, in the
// editor's font and spacing, so the card is never blank and CodeMirror takes over in place
const TextAreaPlaceholder = ({ text }) => (
  <div className="font-['Lora',Georgia,serif] text-[#333] whitespace-pre-wrap break-words" aria-hidden="true">
    {text || <span className="text-[#a8a29e]">Start typing...</span>}
  </div>
);

// The undo/redo trigger. Two icons side by side made the button 53px wide in a row of 36px squares,
// and shrinking a 16-unit arrow pair into one square left it 9.5px tall and illegible. One circular
// pair reads at 20px where a squeezed pair does not, so the mark is Tabler's refresh glyph: two
// circular arrows, heads at opposite corners, backs to each other.
//
// It is drawn at its native size — no transform. Tabler's geometry spans 4–20 with a 2-unit stroke,
// so the ink box is 3–21: an 18-unit square inset 3 units on every side, which is exactly the box
// MdCheckBoxOutlineBlank and MdViewSidebar beside it occupy (both 3–21). Scaling this glyph up to
// "match" a 24-unit frame pushed the stroke past the viewBox on all four sides and the button edge
// clipped it; native size is the correct, uncropped match.
const UNDO_REDO_ARROWS = [
  'M20 11a8.1 8.1 0 0 0-15.5-2m-.5-4v4h4',
  'M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4',
];

const UndoRedoMark = ({ size = 16, className }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {UNDO_REDO_ARROWS.map((d) => <path key={d} d={d} />)}
  </svg>
);

const isMobileOrTouch = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia('(pointer: coarse)').matches || window.matchMedia(BELOW_TABLET_QUERY).matches);

// One mechanism for every toolbar popover (the "more" menu and the undo/redo pill): on any outside
// press — mouse, pen or touch — close it, and let the press land normally on whatever was clicked. A
// press on the editor itself is different: it only dismisses the popover, so the same tap must not
// take focus (which opens the on-screen keyboard) or land on a checkbox underneath the popover.
function useToolbarPopoverDismiss(isOpen, wrapRef, close) {
  useEffect(() => {
    if (!isOpen) return undefined;
    let releaseSwallowedGesture = null;
    const handlePointerDown = (event) => {
      if (wrapRef.current?.contains(event.target)) return;
      close();
      if (!event.target.closest?.('[data-editor-surface]')) return;
      releaseSwallowedGesture?.();
      event.preventDefault();
      event.stopPropagation();
      // The gesture continues after pointerdown: swallow its pointerup/click too, once.
      const swallow = (next) => {
        next.preventDefault();
        next.stopPropagation();
      };
      const endGesture = () => releaseSwallowedGesture?.();
      const onPointerUp = (next) => {
        swallow(next);
        document.removeEventListener('pointerup', onPointerUp, true);
      };
      const onClick = (next) => {
        swallow(next);
        endGesture();
      };
      // Safety net for a gesture that ends without pointerup/click (cancelled touch, drag).
      const timer = setTimeout(endGesture, 500);
      releaseSwallowedGesture = () => {
        clearTimeout(timer);
        document.removeEventListener('pointerup', onPointerUp, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('pointercancel', endGesture, true);
        releaseSwallowedGesture = null;
      };
      document.addEventListener('pointerup', onPointerUp, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('pointercancel', endGesture, true);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      releaseSwallowedGesture?.();
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, wrapRef, close]);
}



const AddEditNotes = ({ type, noteData, onUpdateTabState, onClose, onSaveSuccess, showToastMessage, isActive, onToggleMockPanel, onSummaryReceived, isPanelOpen = false }) => {
  const queryClient = useQueryClient();
  const { data: folders = [] } = useFoldersQuery();
  const [tags, setTags] = useState(noteData?.tags || []);
  const [content, setContent] = useState(noteData?.content || "");
  const [title, setTitle] = useState(noteData?.title || "");
  const [folderId, setFolderId] = useState(noteData?.folderId || null);
  const [showMovePicker, setShowMovePicker] = useState(false);
  const isEditorFullscreen = useUIStore((s) => s.isEditorFullscreen);
  const toggleEditorFullscreen = useUIStore((s) => s.toggleEditorFullscreen);
  // The toolbar sizes itself from the editor's own width (container queries below), not the window:
  // opening the side panel makes the editor narrow, and the old wide layout pushed Save/Discard
  // outside the card on smaller desktop windows.
  // In full screen the dock shrinks to a dot. The toolbar keeps its exact horizontal position (the
  // dot does not move when the side panel narrows the editor): the tools stay on the left and the
  // actions are placed on whichever side of the dot still fits, compacting when they move left.
  const dockMetrics = useMediaQuery(DOCK_MOBILE_QUERY) ? DOCK_METRICS.mobile : DOCK_METRICS.desktop;
  const isBelowTablet = useMediaQuery(BELOW_TABLET_QUERY);
  const toolbarCardH = isBelowTablet ? EDITOR_TOOLBAR_H_PX.phone : EDITOR_TOOLBAR_H_PX.desktop;
  const isMobileOrTouchScreen = useMediaQuery('(pointer: coarse)') || isBelowTablet;
  const toolbarHeight = toolbarCardH;
  // Buttons fill the bar rather than floating in it: one inset, both sizes.
  const toolbarControlH = toolbarHeight - 2 * EDITOR_TOOLBAR_INSET_PX;
  const dotSlotWidth = dockMetrics.height[1] + 16;
  const toolbarRef = useRef(null);
  // active: the dot is in the bar and the actions must make way for it; side/shift: where they end
  // up; compact: the card is too narrow for labels; cramped: the dot leaves the actions too little
  // room for labels even when the card is wide.
  const [toolbarLayout, setToolbarLayout] = useState({ active: false, side: 'right', shift: 0, compact: false, cramped: false });
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const padLeft = parseFloat(cs.paddingLeft) || 0;
      const padRight = parseFloat(cs.paddingRight) || 0;
      const contentWidth = rect.width - padLeft - padRight;
      // The card's width decides the labels, in every mode — once, here. (The CSS used to decide
      // them from a container query while the actions were placed from these same measurements,
      // which left two rulers on one row.)
      const compact = contentWidth < EDITOR_TOOLBAR_COMPACT_PX;
      const set = (next) => setToolbarLayout((prev) => (
        prev.active === next.active
        && prev.side === next.side
        && Math.abs(prev.shift - next.shift) < 0.5
        && prev.compact === next.compact
        && prev.cramped === next.cramped
          ? prev
          : next
      ));
      const rest = { active: false, side: 'right', shift: 0, compact, cramped: false };
      if (!isEditorFullscreen) { set(rest); return; }
      const dotCenterBorder = window.innerWidth / 2 - rect.left;
      const dotWidth = dockMetrics.height[1];
      const inside = dotCenterBorder - dotWidth / 2 >= padLeft
        && dotCenterBorder + dotWidth / 2 <= rect.width - padRight;
      if (!inside) { set(rest); return; }
      const dotCenter = dotCenterBorder - padLeft;
      const slotLeft = dotCenter - dotSlotWidth / 2;
      const slotRight = dotCenter + dotSlotWidth / 2;
      // Progressive, hysteretic: keep the actions on the right until the compact version really
      // cannot fit; only then slide them left of the dot. The labels drop before the buttons move,
      // so a width change doesn't make the whole action group jump for no reason.
      const rightSpace = contentWidth - slotRight;
      const minRight = 148;  // compact actions (140) + a gap
      const wideRight = 270; // full actions (262) + the dot's own slot margin
      setToolbarLayout((prev) => {
        const wasLeft = prev.active && prev.side === 'left';
        const actionsAtRight = wasLeft ? rightSpace >= minRight + 16 : rightSpace >= minRight;
        const side = actionsAtRight ? 'right' : 'left';
        // The group sits at the row's right edge; a transform slides it from there to just left of
        // the dot, so the move can animate instead of teleporting (transform doesn't reflow the row).
        const shift = side === 'left' ? Math.min(0, Math.round(slotLeft - contentWidth)) : 0;
        const next = { active: true, side, shift, compact, cramped: !(rightSpace >= wideRight) };
        return prev.active === next.active
          && prev.side === next.side
          && Math.abs(prev.shift - next.shift) < 0.5
          && prev.compact === next.compact
          && prev.cramped === next.cramped
          ? prev
          : next;
      });
    };
    measure();
    // Border box: the toolbar's content box can stay the same while its side inset (the column
    // padding that keeps the text measure centred) grows in full screen. Watching the content box
    // left the old right offset in place, pushing the actions out to the card edge.
    const observer = new ResizeObserver(measure);
    observer.observe(el, { box: 'border-box' });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isEditorFullscreen, dotSlotWidth, dockMetrics.height]);
  // Labels, icons and the count all follow the same two facts, so the bar can't disagree with itself.
  const toolbarLabelled = !toolbarLayout.compact && !toolbarLayout.cramped;
  const [error, setError] = useState("")
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [tagInputValue, setTagInputValue] = useState("");
  const [editingTagIndex, setEditingTagIndex] = useState(null);
  const [editingTagValue, setEditingTagValue] = useState("");

  // Ref to the CodeMirror editor view for programmatic focus
  const cmViewRef = useRef(null);

  // Undo / redo pill: the trigger after Panel toggles it, and it stays open while you undo/redo.
  // Local state (not a store) so a tab switch, which unmounts this editor, resets it.
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const historyWrapRef = useRef(null);
  const editorHadFocusRef = useRef(false);

  // The "more" menu: Checkbox and Panel. Same open/close rules as the undo/redo pill (one mechanism
  // below), and only one toolbar popover is ever open.
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const moreWrapRef = useRef(null);
  // Picking Checkbox keeps the menu open (like the pill stays up through undo/redo), but the insert
  // arrives as a normal text edit, which is what closes an open popover. This exempts that one
  // change; anything you type afterwards still closes it.
  const keepMoreOpenRef = useRef(false);

  const closeHistory = useCallback(() => setIsHistoryOpen(false), []);
  const closeMore = useCallback(() => setIsMoreOpen(false), []);
  useToolbarPopoverDismiss(isHistoryOpen, historyWrapRef, closeHistory);
  useToolbarPopoverDismiss(isMoreOpen, moreWrapRef, closeMore);

  const toggleHistory = useCallback(() => {
    setIsMoreOpen(false);
    setIsHistoryOpen((open) => !open);
  }, []);

  const toggleMore = useCallback(() => {
    setIsHistoryOpen(false);
    setIsMoreOpen((open) => !open);
  }, []);

  const handleHistoryChange = useCallback(({ canUndo, canRedo }) => {
    setHistoryState((prev) => (prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo }));
  }, []);

  // Typing, deleting or dropping text closes the pill and the menu; the pill's own undo/redo keeps
  // it open, and so does the menu's own checkbox insert (see keepMoreOpenRef).
  const handleEditorUserEdit = useCallback(() => {
    setIsHistoryOpen(false);
    if (keepMoreOpenRef.current) return;
    setIsMoreOpen(false);
  }, []);

  const handleHistoryUndo = useCallback(() => {
    const view = cmViewRef.current;
    if (!view?.quillUndo) return;
    view.quillUndo();
    // Keep the caret (and the on-screen keyboard) where they were; don't steal focus otherwise
    if (editorHadFocusRef.current) view.focus();
  }, []);

  // Closing the "more" menu by picking a row puts the caret back where it was when you opened it —
  // the same hand-back the undo/redo pill does, so the menu doesn't leave you with dead keys. On
  // phones that would open the keyboard, so it only happens when the keyboard was already up.
  const closeMoreAndFocus = useCallback(() => {
    setIsMoreOpen(false);
    if (editorHadFocusRef.current && !isMobileOrTouch()) cmViewRef.current?.focus();
  }, []);

  const handleHistoryRedo = useCallback(() => {
    const view = cmViewRef.current;
    if (!view?.quillRedo) return;
    view.quillRedo();
    if (editorHadFocusRef.current) view.focus();
  }, []);

  // The toolbar's checkbox: inserted in the text itself, at the cursor the user last placed (or at
  // the bottom of the note), so it sits between the paragraphs instead of in a separate pane.
  const handleInsertCheckbox = useCallback(() => {
    const view = cmViewRef.current;
    if (!view?.quillInsertTask) return;
    const inserted = view.quillInsertTask();
    if (!inserted) return;
    // On phones, adding from the toolbar must not open the keyboard; the new task is already
    // scrolled into view and selected, and the user opens the keyboard by tapping it.
    if (!isMobileOrTouch()) view.focus();
  }, []);

  // The scrolling area's reserved scrollbar gutter (always kept, see .editor-scrollbar) is taken
  // back out of its right padding (.editor-column in index.css), so its left and right margins
  // match. Its width depends on the browser and zoom, so it's measured: the element's width minus
  // the width available to its content (it has no border). Re-measured on resize (e.g. zoom).
  const scrollAreaRef = useRef(null);
  useLayoutEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const measure = () => el.style.setProperty('--scrollbar-gutter-w', `${el.offsetWidth - el.clientWidth}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The on-screen keyboard covers the page while the editor is open (utils/virtualKeyboard): the
  // editor keeps its size and the part of the scroll area under the keyboard is made reachable (a
  // spacer of that height at the end), so the line you're on can sit above it. CodeMirror keeps its
  // cursor there (MarkdownEditor); other fields (tags) are scrolled up on focus.
  const keyboardTop = useKeyboardTop();
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  useLayoutEffect(() => {
    const el = scrollAreaRef.current;
    const rawOverlap = keyboardTop === null || !el
      ? 0
      : Math.max(0, Math.round(el.getBoundingClientRect().bottom - keyboardTop));
    // Never reserve more than the scroll area itself: on a short/landscape editor the keyboard can
    // cover the whole thing, and a larger spacer would only create a huge empty run.
    const overlap = Math.min(rawOverlap, el ? el.clientHeight : 0);
    setKeyboardOverlap(overlap);
  }, [keyboardTop]);
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el || keyboardTop === null) return undefined;
    const keepFieldVisible = () => {
      const field = document.activeElement;
      if (!field || !el.contains(field) || field.closest('.cm-editor')) return;
      const overshoot = field.getBoundingClientRect().bottom + 24 - keyboardTop;
      if (overshoot > 0) el.scrollBy({ top: overshoot, behavior: 'smooth' });
    };
    keepFieldVisible();
    el.addEventListener('focusin', keepFieldVisible);
    return () => el.removeEventListener('focusin', keepFieldVisible);
  }, [keyboardTop]);

  const currentNoteId = noteData?._id;

  const tagScrollContainerRef = useRef(null);
  useHorizontalWheel(tagScrollContainerRef);
  const tagInputRef = useRef(null);
  const [showPinnedAddButton, setShowPinnedAddButton] = useState(false);

  const checkTagOverflow = useCallback(() => {
    const el = tagScrollContainerRef.current;
    if (!el) return;
    const isOverflowing = el.scrollWidth > el.clientWidth + 8;
    const isScrolledToEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 16;
    setShowPinnedAddButton(isOverflowing && !isScrolledToEnd);
  }, []);

  useEffect(() => {
    checkTagOverflow();
    window.addEventListener('resize', checkTagOverflow);
    return () => window.removeEventListener('resize', checkTagOverflow);
  }, [tags, checkTagOverflow]);

  const handleScrollToTagInput = () => {
    if (tagScrollContainerRef.current) {
      tagScrollContainerRef.current.scrollTo({
        left: tagScrollContainerRef.current.scrollWidth,
        behavior: 'smooth',
      });
    }
    setTimeout(() => {
      tagInputRef.current?.focus();
    }, 150);
  };

  const [linkPreviews, setLinkPreviews] = useState(noteData?.linkPreviews || []);
  const [isLinkPreviewsOpen, setIsLinkPreviewsOpen] = useState(true);
  const linkPreviewsScrollRef = useRef(null);
  useHorizontalWheel(linkPreviewsScrollRef, isLinkPreviewsOpen && linkPreviews.length > 0);
  const userExpandedLinkPreviewsRef = useRef(false);
  const fetchingUrls = useRef(new Set());
  const fetchingPromises = useRef(new Map());
  const dismissedUrlsRef = useRef(new Set());
  const contentRef = useRef(content);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  const fetchPreview = useCallback(async (url) => {
    dismissedUrlsRef.current.delete(url);
    fetchingUrls.current.add(url);

    // Initial fallback for instantaneous 0ms display on paste
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      // ignore
    }
    const siteName = host.startsWith("www.") ? host.substring(4) : host;
    const initialFallback = {
      url,
      title: url,
      description: "",
      image: "",
      siteName: siteName
    };
    setLinkPreviews(prev => {
      if (prev.some(p => p.url === url)) return prev;
      return [...prev, initialFallback];
    });

    const p = (async () => {
      try {
        const response = await axiosInstance.post("/notes/extract-preview", { url });
        if (response.data && response.data.preview) {
          setLinkPreviews(prev => {
            // Double check if the URL still exists in the latest content before adding it
            const currentUrls = contentRef.current.match(/(https?:\/\/[^\s]+)/g) || [];
            const currentCleanUrls = currentUrls.map(u => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
            if (!currentCleanUrls.includes(url)) return prev.filter(p => p.url !== url);
            return prev.map(p => (p.url === url ? response.data.preview : p));
          });
          return response.data.preview;
        }
        return initialFallback;
      } catch (err) {
        console.error("Failed to fetch link preview for", url, err);
        return initialFallback;
      } finally {
        fetchingUrls.current.delete(url);
        fetchingPromises.current.delete(url);
      }
    })();
    fetchingPromises.current.set(url, p);
    return p;
  }, []);

  const getImmediatePreviewsForSave = useCallback((currentContent, currentPreviews) => {
    const urls = currentContent.match(/(https?:\/\/[^\s]+)/g) || [];
    const cleanUrls = urls.map(u => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
    const uniqueUrls = [...new Set(cleanUrls)];

    return uniqueUrls.map(url => {
      const existing = currentPreviews.find(p => p.url === url);
      if (existing) return existing;
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        // ignore
      }
      const siteName = host.startsWith("www.") ? host.substring(4) : host;
      return {
        url,
        title: url,
        description: "",
        image: "",
        siteName
      };
    });
  }, []);

  useEffect(() => {
    const urls = content.match(/(https?:\/\/[^\s]+)/g) || [];
    const cleanUrls = urls.map(u => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
    const uniqueUrls = [...new Set(cleanUrls)];

    // Sync linkPreviews state to only keep previews of URLs that actually still exist in content
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLinkPreviews(prev => {
      if (prev.length === 0) return prev;
      const filtered = prev.filter(p => uniqueUrls.includes(p.url));
      if (filtered.length !== prev.length) {
        return filtered;
      }
      return prev;
    });
  }, [content]);

  const [refreshingUrls, setRefreshingUrls] = useState(new Set());

  const isSimplePreview = useCallback((preview) => (
    !preview.image && (!preview.description || preview.title === preview.url)
  ), []);

  const handleRefreshPreview = useCallback(async (url) => {
    if (refreshingUrls.has(url)) return;
    setRefreshingUrls((prev) => new Set(prev).add(url));

    try {
      const response = await axiosInstance.post("/notes/extract-preview", { url });
      if (response.data && response.data.preview) {
        const enriched = response.data.preview;
        const currentUrls = contentRef.current.match(/(https?:\/\/[^\s]+)/g) || [];
        const currentCleanUrls = currentUrls.map((u) => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
        if (!currentCleanUrls.includes(url)) return;

        let updatedPreviews = [];
        setLinkPreviews((prev) => {
          const updated = prev.map((p) => (p.url === url ? enriched : p));
          updatedPreviews = updated;
          return updated;
        });

        // Sync active draft in editorRegistry
        if (currentNoteId) {
          const draft = editorRegistry.getDraft(currentNoteId);
          if (draft) {
            editorRegistry.setDraft(currentNoteId, { ...draft, linkPreviews: updatedPreviews });
          }
        }

        // If note is an existing saved note, update draft & baseline and sync query cache
        if (currentNoteId && !noteData?.isDraft) {
          axiosInstance.put(`/edit-note/${currentNoteId}`, { linkPreviews: updatedPreviews }).catch((err) => {
            console.error("Failed to background-save refreshed preview:", err);
          });
          const baseline = editorRegistry.getBaseline(currentNoteId);
          if (baseline) {
            editorRegistry.setBaseline(currentNoteId, { ...baseline, linkPreviews: updatedPreviews });
          }
          const patchList = (list) =>
            list.map((n) => (n._id === currentNoteId ? { ...n, linkPreviews: updatedPreviews } : n));
          const previous = queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES });
          for (const [key, list] of previous) {
            if (!Array.isArray(list)) continue;
            if (list.some((n) => n._id === currentNoteId)) {
              queryClient.setQueryData(key, patchList(list));
            }
          }
        }
        useToastStore.getState().showToast("Preview updated", "success");
      } else {
        useToastStore.getState().showToast("No rich preview available for this link", "info");
      }
    } catch (err) {
      console.error("Failed to refresh link preview for", url, err);
      useToastStore.getState().showToast("Failed to refresh preview", "warning");
    } finally {
      setRefreshingUrls((prev) => {
        const next = new Set(prev);
        next.delete(url);
        return next;
      });
    }
  }, [refreshingUrls, currentNoteId, noteData, queryClient]);

  const handleRemoveLinkPreview = useCallback((urlToRemove) => {
    dismissedUrlsRef.current.add(urlToRemove);
    setLinkPreviews(prev => prev.filter(p => p.url !== urlToRemove));
  }, []);

  const toggleLinkPreviews = useCallback(() => {
    setIsLinkPreviewsOpen((prev) => {
      if (!prev) {
        userExpandedLinkPreviewsRef.current = true;
      }
      return !prev;
    });
  }, []);

  // Stable on purpose: a new onChange makes the text area reconfigure CodeMirror (see MarkdownEditor)
  const handleContentChange = useCallback((val) => {
    setContent(val);
    setError("");
  }, []);

  // Auto-focus the CodeMirror editor when this tab becomes the active tab (desktop only)
  useEffect(() => {
    if (isActive && cmViewRef.current && !isMobileOrTouch()) {
      // Small delay lets the display:none → display:block paint happen first
      const t = setTimeout(() => cmViewRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [isActive]);

  const charCount = content.length;
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;


  useEffect(() => {
    if (onUpdateTabState) onUpdateTabState({ title });
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps


  useEffect(() => {
    if (!onUpdateTabState) return;
    const timer = setTimeout(() => {
      onUpdateTabState({ content, tags, folderId, linkPreviews });
    }, 250);
    return () => clearTimeout(timer);
  }, [content, tags, folderId, linkPreviews]); // eslint-disable-line react-hooks/exhaustive-deps

  const latestDraftRef = useRef();
  // The tab revision this editor was opened with; a different one at unmount
  // means the tab was changed from outside (agent edit, revert).
  const mountRevRef = useRef(noteData?.externalRev || 0);

  // Keep in-memory registry draft immediately up to date for dirty-check evaluations
  useEffect(() => {
    const currentDraft = {
      title,
      content,
      tags,
      folderId,
      linkPreviews,
    };
    latestDraftRef.current = currentDraft;
    if (currentNoteId) {
      editorRegistry.setDraft(currentNoteId, currentDraft);
    }
  }, [currentNoteId, title, content, tags, folderId, linkPreviews]);

  // Whether what this editor holds may be written back on closing: only while the tab is still
  // open (so a discarded tab isn't resurrected) and wasn't changed from outside (agent edit, revert:
  // this copy is stale and would overwrite the new contents)
  const canWriteBackOnClose = useCallback(() => {
    if (!currentNoteId) return false;
    const liveTab = useTabsStore.getState().openTabs.find((t) => t._id === currentNoteId);
    return Boolean(liveTab) && (liveTab.externalRev || 0) === mountRevRef.current;
  }, [currentNoteId]);

  // On unmount (e.g. switching tabs), flush the latest draft. The text area saves its own CodeMirror
  // state (cursor, undo history) under the same rule (MarkdownEditor).
  useEffect(() => () => {
    if (canWriteBackOnClose() && onUpdateTabState && latestDraftRef.current) {
      onUpdateTabState(latestDraftRef.current);
    }
  }, [canWriteBackOnClose, onUpdateTabState]);


  const handleAddTag = () => {
    if (tagInputValue.trim() !== "") {
      const newTag = tagInputValue.trim();
      if (!tags.includes(newTag)) {
        setTags([...tags, newTag]);
      }
      setTagInputValue("");
    }
  };

  const handleRemoveTag = (tagToRemove) => {
    setTags((prevTags) => prevTags.filter((tag) => tag !== tagToRemove));
  };

  const handleSaveEditedTag = (index) => {
    if (editingTagIndex !== index) return;
    const trimmed = editingTagValue.trim().replace(/^#+/, '');
    if (trimmed === "") {
      setTags((prevTags) => prevTags.filter((_, i) => i !== index));
    } else {
      setTags((prevTags) => {
        const updated = [...prevTags];
        const existingIdx = updated.indexOf(trimmed);
        if (existingIdx !== -1 && existingIdx !== index) {
          updated.splice(index, 1);
        } else {
          updated[index] = trimmed;
        }
        return updated;
      });
    }
    setEditingTagIndex(null);
    setEditingTagValue("");
  };


  const handleSaveNote = useCallback(() => {
    try {
      const immediatePreviews = getImmediatePreviewsForSave(content, linkPreviews);

      const isDraft = Boolean(noteData?.isDraft || type === 'add');
      const targetNoteId = isDraft ? generateObjectId() : currentNoteId;

      const originalFolderId = noteData?.folderId || null;
      const currentEffectiveFolderId = folderId || null;
      const folderChanged = originalFolderId !== currentEffectiveFolderId;

      const cachedNote = !isDraft && targetNoteId ? findCachedNote(queryClient, targetNoteId) : null;
      const baseShowInHome = cachedNote?.showInHome !== undefined
        ? Boolean(cachedNote.showInHome)
        : Boolean(noteData?.showInHome);

      let effectiveShowInHome = baseShowInHome;
      if (folderChanged) {
        if (!currentEffectiveFolderId) {
          effectiveShowInHome = false;
        } else if (!originalFolderId) {
          effectiveShowInHome = true;
        }
      }

      const noteObject = {
        _id: targetNoteId,
        title: title || " ",
        content,
        tags,
        folderId: currentEffectiveFolderId,
        showInHome: effectiveShowInHome,
        linkPreviews: immediatePreviews,
        createdAt: noteData?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. Optimistic TanStack Query cache update
      if (isDraft) {
        if (!noteObject.folderId || noteObject.showInHome) {
          queryClient.setQueryData(QUERY_KEYS.HOME_NOTES, (prev = []) => (Array.isArray(prev) ? [...prev, noteObject] : [noteObject]));
        }
        if (noteObject.folderId) {
          queryClient.setQueryData(QUERY_KEYS.FOLDER_NOTES(noteObject.folderId), (prev = []) => (Array.isArray(prev) ? [...prev, noteObject] : [noteObject]));
          queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
        }
      } else {
        const previous = queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES });
        for (const [key, list] of previous) {
          if (!Array.isArray(list)) continue;
          const name = key[1];
          if (name === 'home') {
            const belongsInHome = !noteObject.folderId || noteObject.showInHome === true;
            if (belongsInHome) {
              if (list.some((n) => n._id === targetNoteId)) {
                queryClient.setQueryData(key, list.map((n) => (n._id === targetNoteId ? { ...n, ...noteObject } : n)));
              }
            } else {
              if (list.some((n) => n._id === targetNoteId)) {
                queryClient.setQueryData(key, list.filter((n) => n._id !== targetNoteId));
              }
            }
          } else if (name === 'folder') {
            const folderIdParam = key[2];
            const belongsInThisFolder = Boolean(noteObject.folderId) && String(noteObject.folderId) === String(folderIdParam);
            if (belongsInThisFolder) {
              if (list.some((n) => n._id === targetNoteId)) {
                queryClient.setQueryData(key, list.map((n) => (n._id === targetNoteId ? { ...n, ...noteObject } : n)));
              } else {
                queryClient.setQueryData(key, [...list, noteObject]);
              }
            } else {
              if (list.some((n) => n._id === targetNoteId)) {
                queryClient.setQueryData(key, list.filter((n) => n._id !== targetNoteId));
              }
            }
          } else {
            if (list.some((n) => n._id === targetNoteId)) {
              queryClient.setQueryData(key, list.map((n) => (n._id === targetNoteId ? { ...n, ...noteObject } : n)));
            }
          }
        }
        if (folderChanged) {
          queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
          queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
        }
      }

      // 2. Register baseline & draft in editorRegistry
      editorRegistry.setBaseline(targetNoteId, noteObject);
      editorRegistry.setDraft(targetNoteId, noteObject);

      // 3. Tab closes immediately on frame 0
      onSaveSuccess();

      const notify = showToastMessage || useToastStore.getState().showToast;
      notify(isDraft ? "Note added successfully" : "Note updated successfully", "success");

      // 4. Background persistence with 1-retry transient policy
      const savePayload = {
        title: noteObject.title,
        content: noteObject.content,
        tags: noteObject.tags,
        folderId: noteObject.folderId,
        linkPreviews: noteObject.linkPreviews,
      };
      if (isDraft) {
        savePayload._id = targetNoteId;
        savePayload.showInHome = noteObject.showInHome;
      } else if (folderChanged) {
        savePayload.showInHome = noteObject.showInHome;
      }

      const performSave = async (retryCount = 0) => {
        try {
          const response = isDraft
            ? await axiosInstance.post("/add-note", savePayload)
            : await axiosInstance.put(`/edit-note/${targetNoteId}`, savePayload);

          if (response.data && response.data.note) {
            editorRegistry.setBaseline(targetNoteId, response.data.note);
            editorRegistry.setDraft(targetNoteId, response.data.note);
            if (response.data.indexing) {
              noteIndexingFailed(targetNoteId).then((failed) => {
                if (failed) useToastStore.getState().showToast("Note saved. Embedding failed.", "warning");
              });
            }
          }
        } catch (error) {
          const status = error.response?.status;
          const isTransient = !status || status >= 500 || error.code === 'ECONNABORTED';
          if (isTransient && retryCount < 1) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            return performSave(retryCount + 1);
          }

          // Permanent failure or retry exhausted:
          // Rollback optimistic cache update
          if (isDraft) {
            if (!noteObject.folderId || noteObject.showInHome) {
              queryClient.setQueryData(QUERY_KEYS.HOME_NOTES, (prev = []) => (Array.isArray(prev) ? prev.filter((n) => n._id !== targetNoteId) : []));
            }
            if (noteObject.folderId) {
              queryClient.setQueryData(QUERY_KEYS.FOLDER_NOTES(noteObject.folderId), (prev = []) => (Array.isArray(prev) ? prev.filter((n) => n._id !== targetNoteId) : []));
              queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
            }
          } else {
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
          }

          // Auto-reopen as active tab so draft is preserved in front of the user
          useTabsStore.getState().openTab(noteObject);

          const errorMessage = error.response?.data?.message || "Failed to save note. Changes restored.";
          useToastStore.getState().showToast(errorMessage, "error");
        }
      };

      performSave();
    } catch (error) {
      if (error.response && error.response.data && error.response.data.message) {
        setError(error.response.data.message);
      }
    }
  }, [noteData, currentNoteId, type, title, content, tags, folderId, onSaveSuccess, showToastMessage, linkPreviews, getImmediatePreviewsForSave, queryClient]);

  const handleAddNote = useCallback(() => {
    if (!content && !title) {
      setError("Please enter content");
      return;
    }
    setError("");
    handleSaveNote();
  }, [content, title, handleSaveNote]);

  // "Apply & save" from the agent chat: the same save the Save button does,
  // once the editor has mounted. The claim is taken inside the timer so a
  // StrictMode mount → unmount → mount still saves exactly once.
  useEffect(() => {
    if (!noteData?.pendingSave || !currentNoteId) return;
    const claim = `${currentNoteId}:${noteData.externalRev || 0}`;
    const timer = setTimeout(() => {
      if (claimedAgentSaves.has(claim)) return;
      claimedAgentSaves.add(claim);
      if (onUpdateTabState) onUpdateTabState({ pendingSave: false });
      handleAddNote();
    }, 0);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSummarize = async () => {
    if (!content.trim()) {
      setError("Please enter content to summarize.");
      return;
    }
    setIsSummarizing(true);
    setError("");
    try {
      const response = await axiosInstance.post("/summarize-note", {
        text: content, // Send the current content from the textarea
      });

      if (response.data && response.data.summary) {
        onSummaryReceived(response.data.summary);
      } else {
        onSummaryReceived("Could not summarize the note.");
      }
    } catch (error) {
      console.error("Error summarizing note:", error);
      if (error.response && error.response.data && error.response.data.message) {
        setError("Summarization error: " + error.response.data.message);
      } else {
        setError("An unexpected error occurred during summarization.");
      }
      onSummaryReceived("Failed to summarize.");
    } finally {
      setIsSummarizing(false);
    }
  };

  // An agent edit: 'changes' (a diff of your original against the text now — what opening an edit to
  // review lands on), 'before' (your original, read-only) or 'after' (the note, editable)
  const [agentView, setAgentView] = useState('changes');

  // Cheap derived check; avoid useMemo (React Compiler rejects manual deps here).
  const agentDiffHasChanges = Array.isArray(noteData?.agentDiff) && noteData.agentDiff.some((part) => part.added || part.removed);
  // What you had before the agent's edit: the diff's kept and removed parts
  const agentOriginalContent = Array.isArray(noteData?.agentDiff)
    ? noteData.agentDiff.filter((part) => !part.added).map((part) => part.value).join('')
    : content;
  const agentTitleChanged = noteData?.agentOriginalTitle !== undefined && noteData.agentOriginalTitle !== (noteData.title || '');
  const hasAgentBefore = Boolean(noteData?.agentStaged) && (agentDiffHasChanges || agentTitleChanged);
  const isShowingBefore = hasAgentBefore && agentView === 'before';
  const isShowingChanges = hasAgentBefore && agentView === 'changes';

  // The trigger only belongs to the live editor. A pointer press already closes the pill, but a
  // non-pointer switch (agent Before/Changes) must not leave it open underneath.
  const showLiveEditorTools = !isShowingBefore && !isShowingChanges;
  useEffect(() => {
    if (showLiveEditorTools) return;
    /* eslint-disable react-hooks/set-state-in-effect -- a non-pointer switch (agent Before/Changes)
       swaps the tools out; an open popover must not linger underneath */
    setIsHistoryOpen(false);
    setIsMoreOpen(false);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [showLiveEditorTools]);

  return (
    <div className='editor-wrapper flex flex-col h-full w-full bg-[#f4eadc] overflow-hidden relative' style={EDITOR_CARD_STYLE}>

      {/* Agent-staged: a slim strip in the editor's own language (its meta line, its chips), not a
          yellow banner with a raw line diff — when the agent rewrites prose, every line showed as
          deleted and re-added, in markdown, above the same text again. Before / After swaps the
          body for your original, read-only, in the same editor look. */}
      {noteData?.agentStaged && (
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 md:px-7 pt-3 pb-2.5 border-b border-black/5 font-sans">
          <p className="flex items-center gap-1.5 min-w-0 text-[11px] md:text-[13px] font-medium tracking-wider md:tracking-[0.15em] uppercase text-stone-500">
            <RiSparkling2Fill className="shrink-0 text-[#e85d56] text-xs md:text-sm" />
            <span className="truncate">{type === 'edit' ? 'Edited by the agent' : 'Drafted by the agent'} · unsaved</span>
          </p>
          {/* Every control here is the editor's Folder chip (its height, fill, border, shadow, text);
              the view you're on is a dark ink pill — Changes on its own, Before | After as a pair. */}
          <div className="flex items-center gap-1.5 shrink-0 [--chip-h:26px] md:[--chip-h:34px]">
            {hasAgentBefore && (
              <button
                type="button"
                onClick={() => setAgentView('changes')}
                aria-pressed={agentView === 'changes'}
                className={`${AGENT_CHIP} px-3 ${agentView === 'changes' ? AGENT_CHIP_ON : AGENT_CHIP_OFF}`}
              >
                Changes
              </button>
            )}
            {hasAgentBefore && (
              <div role="tablist" aria-label="Your original or the note now" className="flex items-center h-(--chip-h) rounded-full bg-[#ebe0d3] border border-[#e0d2bf] shadow-sm overflow-hidden">
                {[['before', 'Before'], ['after', 'After']].map(([view, label], idx) => (
                  <span key={view} className="flex items-center h-full">
                    {idx > 0 && <span className="w-px h-3.5 bg-black/10" aria-hidden />}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agentView === view}
                      onClick={() => setAgentView(view)}
                      className={`h-full px-3 text-xs md:text-sm font-sans font-normal transition-colors duration-200 cursor-pointer ${
                        agentView === view ? AGENT_CHIP_ON : 'text-stone-500 hover:bg-[#e4d7c8] hover:text-[#333]'
                      }`}
                    >
                      {label}
                    </button>
                  </span>
                ))}
              </div>
            )}
            {noteData?.agentRevert && (
              <button
                type="button"
                onClick={() => useTabsStore.getState().revertAgentEdit(currentNoteId)}
                title="Put back exactly what you had before the agent's edit"
                className={`${AGENT_CHIP} gap-1.5 px-3 ${AGENT_CHIP_OFF}`}
              >
                <LuUndo2 className="text-sm text-stone-400" />
                Revert
              </button>
            )}
          </div>
        </div>
      )}

      {/* editor content area */}
      <div ref={scrollAreaRef} className='editor-column [--column-pad:1rem] md:[--column-pad:1.75rem] flex-grow flex flex-col pt-4 md:pt-5 pb-4 overflow-y-auto overflow-x-hidden overscroll-contain editor-scrollbar'>

        {/* metadata area */}
        <div className="text-[11px] md:text-[13px] font-medium tracking-wider md:tracking-[0.15em] text-stone-500 mb-0.5 md:mb-1 uppercase flex items-center justify-between gap-1.5 md:gap-2 shrink-0">
          {/* Date · status. The part of the row that gives way on a narrow phone (fading out at its
              end), so the folder pill and the full-screen toggle keep their full size. */}
          <div className="flex min-w-0 pl-8 md:pl-0">
            <FadeTitle className="flex items-center gap-1 md:gap-2 min-w-0">
              <span className="shrink-0">{noteData?.createdAt ? new Date(noteData.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              <span className="text-[16px] leading-none mb-0.5 shrink-0">&middot;</span>
              <span className="shrink-0">{type === 'edit' ? 'EDITED' : 'NEW NOTE'}</span>
            </FadeTitle>
          </div>
          {/* Folder and the full-screen toggle beside it: never shrink. The toggle is round and as
              tall as the folder pill (both use --chip-h: the pill's own height at each size). */}
          <div className="flex items-center gap-1 md:gap-1.5 shrink-0 [--chip-h:26px] md:[--chip-h:34px]">
            {(() => {
              const folderObj = folderId ? folders.find(f => f._id === folderId) : null;
              return (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMovePicker(true);
                  }}
                  className="flex items-center gap-1.5 px-3 h-(--chip-h) bg-[#ebe0d3] hover:bg-[#e4d7c8] text-stone-600 rounded-full transition-all duration-200 text-xs md:text-sm font-sans tracking-normal normal-case border border-[#e0d2bf] shadow-sm cursor-pointer shrink-0"
                  title="Change note folder"
                >
                  {folderObj ? (
                    <>
                      <MdOutlineFolder style={{ color: folderObj.color }} size={16} />
                      <span className="text-[#333] font-medium truncate max-w-[100px] md:max-w-[120px]">{folderObj.name}</span>
                    </>
                  ) : (
                    <>
                      <MdOutlineFolder className="text-stone-400" size={16} />
                      <span className="text-stone-500 font-normal">Folder</span>
                    </>
                  )}
                </button>
              );
            })()}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleEditorFullscreen();
              }}
              className="flex shrink-0 size-(--chip-h) items-center justify-center rounded-full bg-[#ebe0d3] hover:bg-[#e4d7c8] text-stone-600 border border-[#e0d2bf] shadow-sm cursor-pointer transition-colors duration-200"
              title={isEditorFullscreen ? 'Exit full screen' : 'Full screen'}
              aria-label={isEditorFullscreen ? 'Exit full screen' : 'Full screen'}
              aria-pressed={isEditorFullscreen}
            >
              {isEditorFullscreen ? <MdCloseFullscreen className="text-[13px] md:text-[15px]" /> : <MdOpenInFull className="text-[13px] md:text-[15px]" />}
            </button>
          </div>
        </div>

        {/* title area (Before: the title you had, read-only) */}
        {isShowingBefore && (
          <p
            className='w-full font-medium text-[32px] md:text-[40px] text-stone-500 -mt-1 md:-mt-1.5 mb-2 md:mb-3 shrink-0 leading-tight tracking-tight truncate'
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            {noteData.agentOriginalTitle ?? title}
          </p>
        )}
        <input
          type='text'
          className={`w-full bg-transparent outline-none font-medium text-[32px] md:text-[40px] text-[#333] placeholder-stone-400 -mt-1 md:-mt-1.5 mb-2 md:mb-3 caret-[#333] cursor-text shrink-0 h-[1.35em] leading-tight overflow-x-auto overflow-y-hidden tracking-tight ${isShowingBefore ? 'hidden' : ''}`}
          style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          placeholder='Untitled Note'
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setError("");
          }}
        />

        {/* tags and tag input at the top - single horizontal scrollable row with sticky pinned add button when overflowing */}
        <div className="relative flex items-center mb-4 md:mb-6 shrink-0 font-[family-name:Poppins,sans-serif]">
          <div
            ref={tagScrollContainerRef}
            onScroll={checkTagOverflow}
            className="flex items-center gap-1.5 md:gap-2 overflow-x-auto scrollbar-none py-1 -my-1 w-full"
          >
            {tags.map((tag, index) => {
              const isEditing = editingTagIndex === index;
              if (isEditing) {
                return (
                  <span
                    key={index}
                    onMouseDown={(e) => {
                      if (e.target.closest('button')) return;
                      if (e.target.tagName !== 'INPUT') {
                        e.preventDefault();
                      }
                    }}
                    className="inline-flex items-center px-2.5 py-0.5 bg-[#ebe0d3] border border-[#e0d2bf] shadow-xs text-stone-600 text-[13px] leading-[1.5] font-medium rounded-full shrink-0 whitespace-nowrap transition-all duration-150"
                  >
                    <span className="text-[#8a7a68] font-semibold mr-px">#</span>
                    <input
                      type="text"
                      autoFocus
                      onFocus={(e) => e.target.select()}
                      className="bg-transparent text-[13px] leading-[1.5] font-medium outline-none text-stone-700 caret-[#e85d56] cursor-text shrink-0 p-0 m-0"
                      size={Math.max(editingTagValue.length, 1)}
                      style={{ fieldSizing: 'content', minWidth: '1ch' }}
                      value={editingTagValue}
                      onChange={(e) => setEditingTagValue(e.target.value)}
                      onBlur={() => handleSaveEditedTag(index)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveEditedTag(index);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingTagIndex(null);
                          setEditingTagValue("");
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="overflow-hidden transition-all duration-150 ease-out flex items-center justify-center rounded-full hover:bg-black/5 w-3.5 opacity-70 ml-1 text-stone-400 hover:text-stone-700"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingTagIndex(null);
                        setEditingTagValue("");
                        handleRemoveTag(tag);
                      }}
                      title="Remove tag"
                    >
                      <MdClose className="text-xs" />
                    </button>
                  </span>
                );
              }

              return (
                <span
                  key={index}
                  onClick={() => {
                    setEditingTagIndex(index);
                    setEditingTagValue(tag);
                  }}
                  className="inline-flex items-center px-2.5 py-0.5 bg-[#ebe0d3] border border-[#e0d2bf] shadow-xs text-stone-600 text-[13px] leading-[1.5] font-medium rounded-full cursor-pointer shrink-0 whitespace-nowrap group/removetag transition-all duration-150 hover:bg-[#e4d7c8]"
                  title="Click to edit tag"
                >
                  <span className="text-[#8a7a68] font-semibold mr-px">#</span>{tag}
                  <button
                    type="button"
                    className="overflow-hidden transition-all duration-150 ease-out flex items-center justify-center rounded-full hover:bg-black/5 w-0 opacity-0 group-hover/removetag:w-3.5 group-hover/removetag:opacity-100 group-hover/removetag:ml-1 text-stone-400 hover:text-stone-700"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveTag(tag);
                    }}
                    title="Remove tag"
                  >
                    <MdClose className="text-xs" />
                  </button>
                </span>
              );
            })}
            {/* inline tag input with explicit add button and onBlur trigger */}
            <div className="inline-flex items-center gap-1 px-1.5 md:px-2 py-1 bg-transparent shrink-0">
              <button
                type="button"
                onClick={handleAddTag}
                className="text-stone-500 hover:text-[#e85d56] cursor-pointer transition-colors p-0.5 rounded-full hover:bg-black/5 flex items-center justify-center shrink-0"
                title="Add tag"
              >
                <MdAdd className="text-sm md:text-base" />
              </button>
              <input
                ref={tagInputRef}
                type="text"
                placeholder="Add tag"
                className="bg-transparent text-[13px] font-medium outline-none w-20 md:w-28 placeholder-stone-500 text-stone-700 caret-[#e85d56] cursor-text shrink-0"
                value={tagInputValue}
                onChange={(e) => setTagInputValue(e.target.value)}
                onBlur={handleAddTag}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
              />
            </div>
          </div>

          {/* Pinned Plus button on right when tag row overflows and input is scrolled out of view */}
          {showPinnedAddButton && (
            <div className="absolute right-0 top-0 bottom-0 flex items-center bg-gradient-to-l from-[#f4eadc] via-[#f4eadc]/95 to-transparent pl-6 pr-0.5 z-10 pointer-events-auto transition-opacity duration-200">
              <button
                type="button"
                onClick={handleScrollToTagInput}
                className="h-6 w-6 rounded-full bg-[#e85d56] text-white hover:bg-[#fb6d65] shadow-xs hover:shadow-md cursor-pointer transition-all duration-200 ease-out flex items-center justify-center border border-[#e85d56]/10 hover:scale-105 active:scale-95"
                title="Scroll to add tag"
              >
                <MdAdd className="text-sm" />
              </button>
            </div>
          )}
        </div>

        <div className='flex flex-col gap-2 flex-grow'>
          {error && (<p className='text-xs text-[#e85d56] mb-2 shrink-0'>{error}</p>)}

          {/* ── CodeMirror live-preview markdown editor ── */}
          <div 
            data-editor-surface=""
            className={`flex-grow min-w-0 overflow-x-hidden text-[15.5px] leading-[1.55] cursor-text ${isShowingBefore || isShowingChanges ? 'hidden' : ''}`}
               onClick={(e) => {
                 if (e.target === e.currentTarget && cmViewRef.current) {
                   const view = cmViewRef.current;
                   view.dispatch({
                     selection: { anchor: view.state.doc.length },
                   });
                   // Tap below text moves cursor to end and opens keyboard on mobile
                   const isTouch = e.nativeEvent?.pointerType === 'touch' || isMobileOrTouch();
                   if (isTouch && typeof view.focusForTyping === 'function') {
                     view.focusForTyping();
                   } else {
                     view.focus();
                   }
                 }
               }}
               onPaste={(event) => {
                 const pastedText = event.clipboardData?.getData('text') || '';
                 const urls = pastedText.match(/(https?:\/\/[^\s]+)/g) || [];
                 const cleanUrls = urls.map(u => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
                 cleanUrls.forEach(url => fetchPreview(url));
               }}
             >
              <Suspense fallback={<TextAreaPlaceholder text={content} />}>
                <LiveMarkdownEditor
                  noteId={currentNoteId}
                  value={content}
                  onChange={handleContentChange}
                  viewRef={cmViewRef}
                  autoFocus={isActive && !isMobileOrTouchScreen}
                  keepOnClose={canWriteBackOnClose}
                  keyboardOverlap={keyboardOverlap}
                  onHistoryChange={handleHistoryChange}
                  onUserEdit={handleEditorUserEdit}
                  onPasteText={(pastedText) => {
                    const urls = pastedText.match(/(https?:\/\/[^\s]+)/g) || [];
                    const cleanUrls = urls.map(u => u.replace(/[.,#!$%^&*;:{}=_`~()-]+$/, ''));
                    cleanUrls.forEach(url => fetchPreview(url));
                  }}
                />
              </Suspense>
            </div>

          {/* Before: your original, read-only, in the editor's own look (the live editor above is
              only hidden, so switching back keeps your place) */}
          {isShowingBefore && (
            <div className="flex-grow text-[15.5px] leading-[1.55] opacity-70 select-text">
              <Suspense fallback={<TextAreaPlaceholder text={agentOriginalContent} />}>
                <ReadOnlyMarkdown value={agentOriginalContent} />
              </Suspense>
            </div>
          )}

          {/* Changes: a git-style diff of your original against the text as it is now */}
          {isShowingChanges && (
            <Suspense fallback={null}>
              <AgentDiffView
                before={agentOriginalContent}
                after={content}
                titleBefore={noteData.agentOriginalTitle}
                titleAfter={title}
              />
            </Suspense>
          )}

          {/* Link Previews list */}
          {linkPreviews.length > 0 && (
            <div className="flex flex-col gap-2 mt-2.5 border-t border-black/5 pt-2 shrink-0 font-sans">
              <button
                type="button"
                onClick={toggleLinkPreviews}
                aria-expanded={isLinkPreviewsOpen}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#ebe0d3] hover:bg-[#e4d7c8] border border-[#e0d2bf] shadow-xs text-stone-600 hover:text-stone-800 text-xs font-medium rounded-full cursor-pointer select-none self-start transition-colors"
                title={isLinkPreviewsOpen ? "Collapse link previews" : "Expand link previews"}
              >
                <MdOutlineLink size={15} className="text-stone-500 shrink-0" />
                <span>Link Previews</span>
                <MdKeyboardArrowDown
                  size={14}
                  className={`text-stone-500 shrink-0 ${isLinkPreviewsOpen ? 'rotate-0' : '-rotate-90'}`}
                />
              </button>
              {isLinkPreviewsOpen && (
                <div
                  ref={(node) => {
                    linkPreviewsScrollRef.current = node;
                    if (node && userExpandedLinkPreviewsRef.current) {
                      userExpandedLinkPreviewsRef.current = false;
                      const container = scrollAreaRef.current;
                      if (container) {
                        const containerRect = container.getBoundingClientRect();
                        const nodeRect = node.getBoundingClientRect();
                        const distanceBelow = nodeRect.bottom - containerRect.bottom;
                        if (distanceBelow > 0) {
                          container.scrollTop += distanceBelow + 4;
                        }
                      }
                    }
                  }}
                  className="flex gap-2 overflow-x-auto pb-0 previews-scrollbar py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden!"
                >
                  {linkPreviews.map((preview, idx) => (
                    <a 
                      key={idx} 
                      href={preview.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group/preview relative bg-[#ebe0d3]/60 hover:bg-[#e4d7c8]/80 border border-[#e0d2bf] rounded-lg px-2.5 py-2 flex gap-2.5 items-center w-[210px] sm:w-[235px] shrink-0 min-w-0 cursor-pointer transition-colors hover:duration-0"
                    >
                      {preview.image && (
                        <img 
                          src={preview.image} 
                          alt={preview.title} 
                          className="w-9 h-9 sm:w-10 sm:h-10 rounded-md object-cover flex-shrink-0"
                        />
                      )}
                      <div className="flex-grow min-w-0 pr-5">
                        <h5 className="text-xs font-semibold text-[#333] truncate leading-tight">{preview.title || preview.url}</h5>
                        <span className="text-[10px] text-stone-500 font-medium truncate block mt-0.5 uppercase tracking-wider">{preview.siteName}</span>
                      </div>
                      <button 
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          handleRemoveLinkPreview(preview.url);
                        }}
                        className="absolute top-1.5 right-1.5 p-0.5 rounded-full text-stone-400 hover:text-[#e85d56] hover:bg-black/5 transition-colors cursor-pointer"
                        title="Remove preview"
                      >
                        <MdClose size={12} />
                      </button>
                      {isSimplePreview(preview) && (
                        <button 
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleRefreshPreview(preview.url);
                          }}
                          disabled={refreshingUrls.has(preview.url)}
                          className="absolute bottom-1.5 right-1.5 p-0.5 rounded-full text-stone-400 hover:text-stone-700 hover:bg-black/5 transition-colors cursor-pointer disabled:opacity-50"
                          title="Refresh preview"
                        >
                          <MdRefresh size={12} className={refreshingUrls.has(preview.url) ? "animate-spin text-stone-600" : ""} />
                        </button>
                      )}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Room to scroll the end of the note above the on-screen keyboard (0 when it's closed) */}
        {keyboardOverlap > 0 && <div aria-hidden="true" className="shrink-0" style={{ height: keyboardOverlap }} />}
      </div>

      {/* slim line separator */}
      <div className="px-4 md:px-7 shrink-0">
        <div className="h-[1px] w-full bg-black/5" />
      </div>

      {/* Toolbar. A two-sided row: tools left, actions right. In full screen the dock's dot sits
          over the middle of this row, so the actions slide left of it when it leaves them too
          little room. One ruler decides everything about the row — the card's own content width:
          below it the labels and the word count drop and the icons are drawn larger. */}
      <div
        ref={toolbarRef}
        className="editor-column @container [--column-pad:1rem] md:[--column-pad:1.25rem] bg-[#eaddce] items-center gap-1 md:gap-2 shrink-0 flex justify-between"
        style={{ height: toolbarHeight }}
      >

        {/* tools */}
        <div className="flex items-center gap-1 justify-self-start">

          {/* Checkbox and Panel live one level down, behind ⋯: they are occasional, and the row's
              width is better spent on the things you reach for while writing. The dot says the
              side panel is open without opening the menu; the menu repeats it with a tick. */}
          <div ref={moreWrapRef} className="relative flex items-center">
            <button
              type="button"
              onClick={toggleMore}
              onPointerDown={() => {
                // Recorded before the button can blur the editor (same as the undo/redo trigger), so
                // picking a row can hand the caret back.
                editorHadFocusRef.current = Boolean(cmViewRef.current?.hasFocus);
              }}
              className={`relative flex items-center justify-center rounded-lg font-medium transition-colors cursor-pointer ${isMoreOpen ? 'bg-white shadow-sm text-[#333]' : 'text-stone-500 hover:text-[#333] hover:bg-black/5'}`}
              style={{ height: toolbarControlH, width: toolbarControlH }}
              title="More tools"
              aria-label="More tools"
              aria-haspopup="menu"
              aria-expanded={isMoreOpen}
            >
              <MdMoreHoriz size={toolbarLabelled ? EDITOR_TOOLBAR_ICON_PX.labelled : EDITOR_TOOLBAR_ICON_PX.solo} />
              {isPanelOpen && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-[5px] top-[5px] size-1.5 rounded-full bg-[#e85d56]"
                />
              )}
            </button>

            {isMoreOpen && (
              <div
                role="menu"
                aria-label="More tools"
                className="animate-pop-up absolute bottom-full left-0 z-30 mb-3 w-[168px] rounded-2xl border border-[#e0d2bf] bg-[#f4eadc] p-1 shadow-[0_14px_34px_rgba(70,50,30,0.22),0_2px_6px_rgba(70,50,30,0.10)]"
              >
                <div className="flex flex-col gap-0.5">
                  {showLiveEditorTools && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        // Same as the pill's Undo: act, keep the menu up, keep the caret where it
                        // was so you can carry on (this edit itself must not count as "typing").
                        keepMoreOpenRef.current = true;
                        try {
                          handleInsertCheckbox();
                        } finally {
                          keepMoreOpenRef.current = false;
                        }
                      }}
                      className={`group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left font-medium text-[#44403c] transition-colors cursor-pointer hover:bg-[#ebe0d3] ${EDITOR_TOOLBAR_LABEL_CLASS}`}
                    >
                      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-black/[0.04] text-[#8a7a68] transition-colors group-hover:bg-white/60">
                        <MdCheckBoxOutlineBlank className="text-base" />
                      </span>
                      Checkbox
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={isPanelOpen}
                    onClick={() => {
                      closeMoreAndFocus();
                      onToggleMockPanel?.();
                    }}
                    className={`group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left font-medium text-[#44403c] transition-colors cursor-pointer hover:bg-[#ebe0d3] ${EDITOR_TOOLBAR_LABEL_CLASS}`}
                  >
                    <span
                      className={`grid size-7 shrink-0 place-items-center rounded-lg transition-colors ${
                        isPanelOpen
                          ? 'bg-[#e85d56]/10 text-[#e85d56]'
                          : 'bg-black/[0.04] text-[#8a7a68] group-hover:bg-white/60'
                      }`}
                    >
                      <MdViewSidebar className="text-base" />
                    </span>
                    Panel
                    {isPanelOpen && <MdCheck aria-hidden="true" className="ml-auto text-sm text-[#e85d56]" />}
                  </button>
                </div>

                {/* Same tail as the undo/redo pill, pointing at the trigger (18px in from its left) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-1.5 left-[13px] size-2.5 rotate-45 rounded-br-[2px] border-r border-b border-[#e0d2bf] bg-[#f4eadc]"
                />
              </div>
            )}
          </div>

          <button
            onClick={handleSummarize}
            disabled={isSummarizing || !content.trim()}
            className={`flex items-center justify-center gap-1.5 px-2 md:px-3 rounded-lg font-medium transition-colors cursor-pointer ${EDITOR_TOOLBAR_LABEL_CLASS} ${isSummarizing ? 'opacity-50 animate-pulse text-[#e85d56]' : !content.trim() ? 'opacity-40 cursor-not-allowed text-stone-500' : 'text-stone-500 hover:text-[#e85d56] hover:bg-orange-50'}`}
            style={{ height: toolbarControlH }}
            title="Summarize"
          >
            <FaWandMagicSparkles size={toolbarLabelled ? EDITOR_TOOLBAR_ICON_PX.labelled : EDITOR_TOOLBAR_ICON_PX.solo} />
            {toolbarLabelled && <span>{isSummarizing ? "Summarizing..." : "Summarize"}</span>}
          </button>

          {showLiveEditorTools && (
            <div
              ref={historyWrapRef}
              className="relative flex items-center"
              onPointerDown={() => {
                // Recorded before the button can blur the editor, so undo/redo can give focus back
                editorHadFocusRef.current = Boolean(cmViewRef.current?.hasFocus);
              }}
            >
              <button
                type="button"
                onClick={toggleHistory}
                className={`flex items-center justify-center gap-1.5 px-2 md:px-3 rounded-lg font-medium transition-colors cursor-pointer ${EDITOR_TOOLBAR_LABEL_CLASS} ${isHistoryOpen ? 'bg-white shadow-sm text-[#333]' : 'text-stone-500 hover:text-[#333] hover:bg-black/5'}`}
                style={{ height: toolbarControlH }}
                title="Undo / redo"
                aria-label="Undo and redo"
                aria-expanded={isHistoryOpen}
              >
                <UndoRedoMark size={toolbarLabelled ? EDITOR_TOOLBAR_ICON_PX.labelled : EDITOR_TOOLBAR_ICON_PX.solo} />
                {toolbarLabelled && <span>History</span>}
              </button>

              {isHistoryOpen && (
                // Positioning stays on the wrapper: the pill is centred with a translate, and the
                // entrance animation's own transform would fight it. The visual box inside animates.
                <div className="absolute bottom-full left-1/2 z-30 mb-3 -translate-x-1/2">
                  <div
                    role="group"
                    aria-label="Undo and redo"
                    style={{ '--popup-origin': '50% 100%' }}
                    className="animate-pop-up relative flex items-center gap-0.5 rounded-full border border-[#e0d2bf] bg-[#f4eadc] p-1 whitespace-nowrap shadow-[0_14px_34px_rgba(70,50,30,0.22),0_2px_6px_rgba(70,50,30,0.10)] select-none"
                  >
                    <button
                      type="button"
                      onClick={handleHistoryUndo}
                      disabled={!historyState.canUndo}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-2 font-medium text-[#44403c] transition-colors cursor-pointer hover:bg-[#ebe0d3] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent ${EDITOR_TOOLBAR_LABEL_CLASS}`}
                    >
                      <LuUndo2 className="text-sm" />
                      Undo
                    </button>
                    <span className="my-1 w-px self-stretch bg-black/10" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={handleHistoryRedo}
                      disabled={!historyState.canRedo}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-2 font-medium text-[#44403c] transition-colors cursor-pointer hover:bg-[#ebe0d3] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent ${EDITOR_TOOLBAR_LABEL_CLASS}`}
                    >
                      <LuRedo2 className="text-sm" />
                      Redo
                    </button>
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-1/2 -bottom-1.5 size-2.5 -translate-x-1/2 rotate-45 rounded-br-[2px] border-r border-b border-[#e0d2bf] bg-[#f4eadc]"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

        </div>

        {/* actions */}
        <div
          className="flex items-center gap-1 md:gap-2 shrink-0 justify-self-end transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{ transform: `translateX(${toolbarLayout.shift}px)` }}
        >

          <span className={`${toolbarLabelled ? '' : 'hidden'} ${EDITOR_TOOLBAR_COUNT_CLASS} text-stone-400 font-medium whitespace-nowrap`}>
            {wordCount}w &middot; {charCount}ch
          </span>

          <button
            onClick={onClose}
            className={`px-2 md:px-3 rounded-lg text-stone-500 font-medium hover:text-[#e85d56] cursor-pointer hover:bg-[#e85d56]/10 transition-colors whitespace-nowrap ${EDITOR_TOOLBAR_LABEL_CLASS}`}
            style={{ height: toolbarControlH }}
          >
            Discard
          </button>
          <button
            onClick={handleAddNote}
            className={`px-3 md:px-4 rounded-lg font-medium text-white cursor-pointer bg-[#e85d56] hover:bg-[#fb6d65] hover:shadow-md transition-all flex items-center gap-1.5 whitespace-nowrap ${EDITOR_TOOLBAR_LABEL_CLASS}`}
            style={{ height: toolbarControlH }}
          >
            <span>{toolbarLabelled ? (type === "edit" ? "Save Changes" : "Save Note") : "Save"}</span>
          </button>
        </div>

      </div>
      <MoveToPicker
        isOpen={showMovePicker}
        onClose={() => setShowMovePicker(false)}
        currentFolderId={folderId}
        onMove={(targetFolderId) => setFolderId(targetFolderId)}
      />
    </div>

  )
}

export default memo(AddEditNotes);
