import React, { memo, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, cloneElement } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { 
  MdDelete, MdCheckBoxOutlineBlank, MdCheckBox, MdRestore, 
  MdDeleteForever, MdOutlineArchive, MdOutlineUnarchive, 
  MdOutlineFolder, MdArrowOutward, MdMoreVert, 
  MdOutlineHome, MdHome 
} from "react-icons/md";
import { useSortable } from '@dnd-kit/sortable';
import { preloadMarkdownEditor } from '../Editor/markdownEditorLoader';
import { CSS } from '@dnd-kit/utilities';
import { useFoldersQuery } from '../../hooks/useNotesQuery';
import { useFoldersStore } from '../../store/useFoldersStore';
import { useTabsStore } from '../../store/useTabsStore';
import { MOBILE_QUERY } from '../../constants/breakpoints';
import MoveToPicker from './MoveToPicker';
import { useMenuPlacement, buttonAnchor, contextMenuKind, shutterMenuVariants, shutterItemVariants, TOUCH_MENU_ZOOM } from './menuPlacement';

// NotesGrid slides the cards to their places itself; dnd-kit animating the same moves would fight it
const animateLayoutChanges = () => false;

// ── Markdown component overrides for the compact card preview ────────────────
const CARD_MD_COMPONENTS = {
  h1: ({ children }) => <span className="font-bold text-[#333] block">{children}</span>,
  h2: ({ children }) => <span className="font-bold text-[#444] block">{children}</span>,
  h3: ({ children }) => <span className="font-semibold text-[#444] block">{children}</span>,
  h4: ({ children }) => <span className="font-semibold block">{children}</span>,
  h5: ({ children }) => <span className="font-medium block">{children}</span>,
  h6: ({ children }) => <span className="font-medium block">{children}</span>,
  p: ({ children }) => <span className="block">{children}</span>,
  strong: ({ children }) => <span className="font-bold">{children}</span>,
  em: ({ children }) => <span className="italic">{children}</span>,
  del: ({ children }) => <span className="line-through text-stone-400">{children}</span>,
  code: ({ children }) => (
    <code className="font-mono text-xs bg-black/5 px-1 rounded">{children}</code>
  ),
  pre: ({ children }) => <span className="block font-mono text-xs bg-black/5 px-2 py-1 rounded my-0.5">{children}</span>,
  ul: ({ children }) => <ul className="list-disc pl-4 marker:text-[#9c9892]">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-4 marker:text-[#9c9892]">{children}</ol>,
  li: ({ children, className, node }) => {
    const isTask = className && className.includes('task-list-item');
    if (isTask) {
      const line = node?.position?.start?.line;
      return <li data-task-item="" data-task-line={line} className="list-none -ml-4 pl-0">{children}</li>;
    }
    return <li className="pl-1">{children}</li>;
  },
  input: ({ type, checked }) => {
    if (type === 'checkbox') {
      const icon = checked
        ? <MdCheckBox className="inline text-[#e85d56] mr-1.5 align-text-bottom text-lg" />
        : <MdCheckBoxOutlineBlank className="inline text-[#9c9892] mr-1.5 align-text-bottom text-lg" />;
      return <span data-task-check="" className="inline cursor-pointer">{icon}</span>;
    }
    return <input type={type} checked={checked} readOnly />;
  },
  a: ({ children }) => <span className="text-[#d97757] underline">{children}</span>,
  blockquote: ({ children }) => (
    <span className="block pl-2 border-l-2 border-[#e8dcc8] text-[#78716c] italic">{children}</span>
  ),
  hr: () => <span className="block border-t border-[#e8dcc8] my-1" />,
  table: () => <span className="text-xs text-stone-400 italic">[table]</span>,
};

// Stable plugin array hoisted to module scope to avoid re-initializing unified processor on every render
const CARD_MD_PLUGINS = [remarkGfm];

const PREVIEW_CHARS = 150;

// ── Inner static rendering component ─────────────────────────────────────────
const InnerNoteCard = memo(({
  title, content, tags, folder, folderId,
  isTrash, isArchived, showInHome, isDragging, isOverlay, hideFolderBadge,
  linkPreviews, onDelete, onArchive, onToggleHome, onMove, onTaskToggle, onRestore,
  isMenuOpen, toggleMenu, index, coords, setCoords
}) => {
  const [shouldAnimate, setShouldAnimate] = useState(true);
  const [hasBeenVisible, setHasBeenVisible] = useState(isOverlay || index < 8);
  const [showMovePicker, setShowMovePicker] = useState(false);
  const observerTargetRef = useRef(null);

  // Card preview: cut between lines, so a task line (`- [ ] …`) is never sliced in half and shown
  // as stray markdown text
  const markdownSlice = useMemo(() => {
    const text = content || '';
    if (text.length <= 500) return text;
    const cut = text.slice(0, 500);
    const lineBreak = cut.lastIndexOf('\n');
    return lineBreak > 250 ? cut.slice(0, lineBreak) : cut;
  }, [content]);
  // Parsed once per text: the card still re-renders (e.g. to replay its fade-in after the editor closes),
  // but React reuses this element as is instead of running the markdown parser again
  const markdownPreview = useMemo(() => (
    <ReactMarkdown remarkPlugins={CARD_MD_PLUGINS} components={CARD_MD_COMPONENTS}>
      {markdownSlice}
    </ReactMarkdown>
  ), [markdownSlice]);


  const setActiveDropdownNoteId = useFoldersStore((s) => s.setActiveDropdownNoteId);
  const isEditorActive = useTabsStore((s) => s.activeTabId !== 'home');
  const wasEditorActiveRef = useRef(isEditorActive);

  useLayoutEffect(() => {
    if (wasEditorActiveRef.current && !isEditorActive) {
      setShouldAnimate(true);
    }
    wasEditorActiveRef.current = isEditorActive;
  }, [isEditorActive]);

  useEffect(() => {
    const el = observerTargetRef.current;
    if (!el || hasBeenVisible || isOverlay) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setHasBeenVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '150px 0px' },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasBeenVisible, isOverlay]);

  // Unified menu item configuration matching FolderCard context menu
  // `instantClose`: the action opens a dialog that covers the screen, so the menu can vanish at once
  // instead of playing the Framer exit (which would rewrite its transform every frame while the
  // dialog opens). Items that stay on screen (Home, Rename, Color) keep the exit animation.
  const menuItems = isTrash ? [
    {
      label: "Restore Note",
      icon: <MdRestore size={14} />,
      onClick: () => onRestore && onRestore(),
      variant: "success",
      dividerBefore: false
    },
    {
      label: "Delete Forever",
      icon: <MdDeleteForever size={14} />,
      onClick: () => onDelete && onDelete(),
      variant: "danger",
      dividerBefore: true,
      instantClose: true
    }
  ] : [
    ...(folderId && folder && onToggleHome ? [{
      label: showInHome ? "Un Home" : "Home",
      icon: showInHome ? <MdHome size={14} className="text-[#e85d56]" /> : <MdOutlineHome size={14} />,
      onClick: () => onToggleHome && onToggleHome(),
      dividerBefore: false
    }] : []),
    ...(onMove ? [{
      label: "Folder",
      icon: <MdOutlineFolder size={14} />,
      onClick: () => setShowMovePicker(true),
      dividerBefore: false,
      instantClose: true
    }] : []),
    ...(onArchive ? [{
      label: isArchived ? "Unarchive" : "Archive",
      icon: isArchived ? <MdOutlineUnarchive size={14} /> : <MdOutlineArchive size={14} />,
      onClick: () => onArchive && onArchive(),
      dividerBefore: false,
      instantClose: true
    }] : []),
    ...(onDelete ? [{
      label: "Trash",
      icon: <MdDelete size={14} />,
      onClick: () => {
        onDelete && onDelete();
      },
      variant: "danger",
      dividerBefore: true,
      instantClose: true
    }] : [])
  ];

  // Placed by how it was opened (right-click, long-press, ⋮), from its real size, and opening from
  // the edge nearest that: see menuPlacement
  const [measureMenu, menuPlace] = useMenuPlacement(coords);
  // The menu's box and rows, as they always looked; touch screens get it scaled up evenly
  // (TOUCH_MENU_ZOOM). `up` mirrors the rows' drift for a menu opening upwards.
  const renderMenuBody = (up) => (
    <div className={`bg-[#1e1e20] p-1 rounded-2xl shadow-2xl flex flex-col gap-[5px] min-w-[165px] border-0 outline-none overflow-hidden ${TOUCH_MENU_ZOOM}`}>
      {menuItems.map((item, idx) => (
        <motion.button
          key={idx}
          type="button"
          custom={up}
          variants={shutterItemVariants}
          onClick={() => {
            setActiveDropdownNoteId(null);
            // Drop the menu in the same render as its owner, so AnimatePresence never starts the
            // Framer exit loop (scaleY/y) while the dialog is opening. See `instantClose` above.
            if (item.instantClose) setCoords(null);
            item.onClick();
          }}
          className={`flex items-center justify-between gap-3 px-2 py-[6px] rounded-xl cursor-pointer transition-colors duration-75 hover:duration-0 text-left text-[13px] font-medium w-full ${
            item.variant === 'danger'
              ? 'hover:bg-[#e85d56]/20 hover:text-[#e85d56] text-[#e85d56]'
              : item.variant === 'success'
              ? 'hover:bg-emerald-500/20 hover:text-emerald-400 text-emerald-400'
              : 'hover:bg-white/[0.15] hover:text-white text-stone-300'
          }`}
        >
          <span>{item.label}</span>
          {cloneElement(item.icon, { className: "shrink-0" })}
        </motion.button>
      ))}
    </div>
  );

  return (
    <div
      ref={observerTargetRef}
      onAnimationEnd={() => setShouldAnimate(false)}
      className={`group border w-full border-gray-700 rounded-[20px] md:rounded-3xl p-3 md:p-4 bg-[#f8ecdc] note-card relative select-none overflow-hidden transition-transform duration-200 ease-out [-webkit-touch-callout:none] flex flex-col max-h-[23.75rem] md:max-h-[24.375rem]
        ${shouldAnimate && !isOverlay ? 'animate-card-fade-in' : ''}
        ${isDragging ? 'opacity-30' : 'opacity-100'}
        ${isMenuOpen ? 'ring-1 ring-white/10' : ''}
        ${isOverlay ? 'note-card-lift' : (isDragging ? '' : 'shadow-xs')}`}
    >
      <div className="flex flex-col min-h-0">
        <div className="relative shrink-0">
          <h4 className="text-xl md:text-2xl font-semibold tracking-tight text-[#e85d56] leading-tight pr-1 line-clamp-3">
            {/* The dots cost the first line 28px, not every line: this float is exactly one line tall
                (1.25em = leading-tight), so the lines under it run the full card width. Without it a
                narrow card broke "Multi-Stage" after the hyphen — its only break point — into
                "Multi-" / "Stage". The dragged copy keeps the same spacer, with the dots invisible. */}
            <span aria-hidden="true" className="float-right h-[1.25em] w-[28px]" />
            {title}
          </h4>

          <div className={`absolute right-0 top-0 no-card-click ${isOverlay ? 'invisible' : ''}`} aria-hidden={isOverlay || undefined}>
            <button
              type="button"
              onClick={toggleMenu}
              tabIndex={isOverlay ? -1 : undefined}
              // pointer-coarse:before = an invisible, finger-sized (44px) tap area around the 28px button
              className="relative p-1 -mr-1 -mt-1 rounded-full text-stone-400 hover:text-stone-700 hover:bg-black/5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-all cursor-pointer flex items-center justify-center pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']"
              title="Note options"
            >
              <MdMoreVert size={20} />
            </button>
          </div>
        </div>

        {(isMenuOpen || coords) && createPortal(
          <>
            {/* Rendered hidden first, only to measure it, so it opens already placed and knows
                which way it unfolds (menuPlacement) */}
            {isMenuOpen && coords && !menuPlace && (
              <div ref={measureMenu} aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, visibility: 'hidden', pointerEvents: 'none' }}>
                {renderMenuBody(false)}
              </div>
            )}
            <AnimatePresence onExitComplete={() => setCoords(null)}>
              {isMenuOpen && menuPlace && (
                <motion.div
                  key="note-context-menu"
                  initial="closed"
                  animate="open"
                  exit="closed"
                  custom={menuPlace.up}
                  variants={shutterMenuVariants}
                  style={{ position: 'fixed', left: menuPlace.left, top: menuPlace.top, zIndex: 9999, originY: menuPlace.up ? 1 : 0 }}
                  className="no-card-click select-none"
                  data-note-menu=""
                  onClick={(e) => e.stopPropagation()}
                >
                  {renderMenuBody(menuPlace.up)}
                </motion.div>
              )}
            </AnimatePresence>
          </>,
          document.body
        )}

        <div
          className="font-medium mt-1.5 md:mt-2 text-[#494949] text-sm overflow-hidden break-words min-h-0"
          style={{
            // The card has a hard max-height, so this body is the only element that gives way when
            // a note has link previews. The fade is relative to the body's own height because it can
            // now be far shorter than the 9rem ceiling.
            maxHeight: '9rem',
            WebkitMaskImage: 'linear-gradient(to bottom, black 0, black calc(100% - 0.75rem), transparent 100%)',
            maskImage: 'linear-gradient(to bottom, black 0, black calc(100% - 0.75rem), transparent 100%)',
          }}
          onClick={(event) => {
            if (!onTaskToggle) return;
            const check = event.target.closest?.('[data-task-check]');
            if (!check) return;
            const item = check.closest('li[data-task-item]');
            if (!item) return;
            // Ticking a box on a card must not also open the note
            event.stopPropagation();
            const items = [...event.currentTarget.querySelectorAll('li[data-task-item]')];
            const index = items.indexOf(item);
            const line = Number(item.dataset.taskLine);
            if (index >= 0) onTaskToggle(index, Number.isInteger(line) && line > 0 ? line : undefined);
          }}
        >
          {hasBeenVisible ? markdownPreview : (
            <span className="whitespace-pre-wrap">{(content || '').slice(0, PREVIEW_CHARS)}{(content || '').length > PREVIEW_CHARS ? '…' : ''}</span>
          )}
        </div>

        {/* Tags & Folder Row */}
        <div className="flex items-center justify-between gap-2 mt-1 shrink-0">
          <div 
            className="flex items-center gap-2 flex-grow overflow-hidden"
            style={{
              WebkitMaskImage: 'linear-gradient(to right, black 85%, transparent 100%)',
              maskImage: 'linear-gradient(to right, black 85%, transparent 100%)',
            }}
          >
            {!hideFolderBadge && folder && (
              <div 
                style={{ color: folder.color, backgroundColor: `${folder.color}15` }}
                className="flex items-center text-[12px] leading-[15px] sm:text-xs sm:leading-4 font-semibold px-2 py-0.5 rounded-full select-none no-card-click truncate max-w-[120px] shrink-0"
                title={`In folder: ${folder.name}`}
              >
                <MdOutlineFolder size={13} className="mr-1 flex-shrink-0" />
                <span className="truncate">{folder.name}</span>
              </div>
            )}
            {tags && tags.map((t, idx) => (
              <span key={idx} className="text-[12px] leading-[15px] sm:text-xs sm:leading-4 px-2 py-0.5 rounded-full bg-black/5 text-stone-600 font-semibold shrink-0 select-none">
                #{t}
              </span>
            ))}
          </div>
        </div>

        {linkPreviews && linkPreviews.length > 0 && (
          <div className="mt-1.5 md:mt-2 -mx-3 md:-mx-4 -mb-3 md:-mb-4 flex flex-col shrink-0 no-card-click border-t border-stone-200/80 rounded-b-[20px] md:rounded-b-3xl overflow-hidden" style={{ WebkitMaskImage: '-webkit-radial-gradient(white, black)' }}>
            {linkPreviews.slice(0, 3).map((preview, idx) => (
              <a 
                key={idx}
                href={preview.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className={`flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-3 md:px-4 md:py-2.5 bg-black/[0.06] hover:bg-black/[0.12] transition-all duration-200 hover:duration-0 ${idx !== 0 ? 'border-t border-stone-200/80' : ''}`}
              >
                <MdArrowOutward size={18} className="hidden sm:block text-black/30 flex-shrink-0 group-hover:text-black/50 transition-colors" />
                {preview.image && (
                  <img 
                    src={preview.image} 
                    alt={preview.title || ''}
                    className="w-10 h-10 object-cover rounded-md flex-shrink-0 border border-black/5 shadow-sm"
                  />
                )}
                <div className="flex-grow min-w-0">
                  <div className="text-xs font-bold text-black/70 truncate leading-snug">{preview.title || preview.url}</div>
                  {preview.siteName && (
                    <div className="text-[10px] text-black/50 font-bold truncate mt-0.5 uppercase tracking-normal sm:tracking-wider">{preview.siteName}</div>
                  )}
                </div>
              </a>
            ))}
          </div>
        )}
      </div>

      {/* Move to Folder Picker Modal */}
      {showMovePicker && createPortal(
        <MoveToPicker
          isOpen={showMovePicker}
          currentFolderId={folderId}
          onClose={() => setShowMovePicker(false)}
          onMove={onMove}
        />,
        document.body
      )}
    </div>
  );
});

InnerNoteCard.displayName = 'InnerNoteCard';

const NoteCard = ({
  id, title, content, tags,
  onEdit, onDelete,
  onTaskToggle,
  isTrash, onRestore, isArchived, onArchive,
  showInHome, onToggleHome, onMove,
  isOverlay, index = 0,
  folderId,
  hideFolderBadge = false,
  linkPreviews = [],
}) => {
  // Only "is MY menu open": a card subscribed to which menu is open re-rendered (every card) whenever
  // any menu opened or closed
  const isMenuOpen = useFoldersStore((s) => s.activeDropdownNoteId === id);
  const setActiveDropdownNoteId = useFoldersStore((s) => s.setActiveDropdownNoteId);
  const [coords, setCoords] = useState(null);

  const {
    attributes, listeners, setNodeRef, transform, transition, isDragging,
  } = useSortable({
    id,
    animateLayoutChanges,
  });

  const longPressTimerRef = useRef(null);
  const touchStartPosRef = useRef({ x: 0, y: 0 });
  // Long-press hold state & release guard:
  // Timer runs at 500ms matching dnd-kit. Guards both the in-hold contextmenu on mobile and the release
  // click tap so the popup stays open, without interfering with card dragging.
  const isHoldingAfterLongPressRef = useRef(false);
  const ignoreClicksUntilRef = useRef(0);

  useEffect(() => {
    if (!isMenuOpen) return;

    const handleOutsideClick = (e) => {
      // Still holding after long-press, or release tap just after lifting: keep menu open
      if (isHoldingAfterLongPressRef.current || performance.now() < ignoreClicksUntilRef.current) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (e.target.closest?.('[data-note-menu]')) return;
      e.stopPropagation();
      e.preventDefault();
      setActiveDropdownNoteId(null);
    };
    const handleScroll = () => {
      setActiveDropdownNoteId(null);
    };

    // 'click' uses capture (true) to swallow outside clicks without clicking cards underneath.
    // 'contextmenu' stays bubble (false) so mobile touch-and-hold is not intercepted on document.
    document.addEventListener('click', handleOutsideClick, true);
    document.addEventListener('contextmenu', handleOutsideClick);
    document.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    return () => {
      document.removeEventListener('click', handleOutsideClick, true);
      document.removeEventListener('contextmenu', handleOutsideClick);
      document.removeEventListener('scroll', handleScroll, { capture: true });
    };
  }, [isMenuOpen, setActiveDropdownNoteId]);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
      }
    };
  }, [isDragging]);

  // Stable, so the memoised inner card doesn't re-render just because this one did
  const toggleMenu = useCallback((e) => {
    e?.stopPropagation?.();
    if (isMenuOpen) {
      setActiveDropdownNoteId(null);
    } else {
      setCoords(buttonAnchor(e.currentTarget));
      setActiveDropdownNoteId(id);
    }
  }, [isMenuOpen, id, setActiveDropdownNoteId]);

  const handleTouchStart = (e) => {
    isHoldingAfterLongPressRef.current = false;
    if (isDragging || isOverlay) return;
    const { activeDropdownNoteId, activeDropdownFolderId } = useFoldersStore.getState();
    if (activeDropdownNoteId !== null || activeDropdownFolderId !== null) return;

    const touch = e.touches[0];
    if (!touch) return;
    touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };

    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      isHoldingAfterLongPressRef.current = true;
      flushSync(() => {
        setCoords({ kind: 'touch', x: touchStartPosRef.current.x, y: touchStartPosRef.current.y });
        setActiveDropdownNoteId(id);
      });
    }, 500);
  };

  const handleTouchMove = (e) => {
    if (isOverlay) return;
    if (isDragging) {
      // Card is being dragged — close dropdown if open
      if (isMenuOpen) {
        setActiveDropdownNoteId(null);
        setCoords(null);
      }
      return;
    }
    const touch = e.touches[0];
    if (!touch) return;
    const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
    const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
    if (dx > 20 || dy > 20) {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (isMenuOpen) {
        setActiveDropdownNoteId(null);
        setCoords(null);
      }
    }
  };

  const handleTouchEnd = (e) => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (isHoldingAfterLongPressRef.current) {
      isHoldingAfterLongPressRef.current = false;
      if (e?.cancelable) e.preventDefault();
      ignoreClicksUntilRef.current = performance.now() + 400;
    }
  };

  const style = {
    transform: CSS.Translate.toString(transform),
    transition: isDragging ? undefined : transition,
    zIndex: isOverlay ? 100 : (isDragging ? 0 : (isMenuOpen ? 40 : 'auto')),
    opacity: 1,
    touchAction: isDragging ? 'none' : 'pan-y',
  };

  const { data: folders = [] } = useFoldersQuery();
  const folder = folderId ? folders.find(f => f._id === folderId) : null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onTouchStart={(e) => {
        listeners?.onTouchStart?.(e);
        handleTouchStart(e);
      }}
      onTouchMove={(e) => {
        listeners?.onTouchMove?.(e);
        handleTouchMove(e);
      }}
      onTouchEnd={(e) => {
        listeners?.onTouchEnd?.(e);
        handleTouchEnd(e);
      }}
      onTouchCancel={(e) => {
        listeners?.onTouchCancel?.(e);
        handleTouchEnd(e);
      }}
      // Pressing a card starts loading the editor's text area, so it's ready when the note opens
      onPointerDownCapture={preloadMarkdownEditor}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isOverlay || isDragging || isMenuOpen) return;
        setCoords({ kind: contextMenuKind(e), x: e.clientX, y: e.clientY });
        setActiveDropdownNoteId(id);
      }}
      onClick={(e) => {
        if (e.target.closest('.no-card-click') || isDragging || isOverlay) return;
        const { activeDropdownNoteId, activeDropdownFolderId, setActiveDropdownNoteId, setActiveDropdownFolderId } = useFoldersStore.getState();
        // While a menu is open, a tap on a card closes it (and doesn't open the note), this card's own
        // menu included; only the tap that ends the long-press which opened it is skipped
        if (activeDropdownNoteId !== null || activeDropdownFolderId !== null) {
          e.stopPropagation();
          e.preventDefault();
          if ((isHoldingAfterLongPressRef.current || performance.now() < ignoreClicksUntilRef.current) && activeDropdownNoteId === id) {
            return;
          }
          setActiveDropdownNoteId(null);
          setActiveDropdownFolderId(null);
          return;
        }
        onEdit?.();
      }}
      className={`w-full note-card-wrapper cursor-grab active:cursor-grabbing select-none [touch-action:manipulation] [-webkit-touch-callout:none] ${isDragging ? 'is-dragging-active touch-none' : ''}`}
    >
      <InnerNoteCard
        id={id}
        title={title}
        content={content}
        tags={tags}
        folder={folder}
        folderId={folderId}
        isTrash={isTrash}
        isArchived={isArchived}
        showInHome={showInHome}
        isDragging={isDragging}
        isOverlay={isOverlay}
        hideFolderBadge={hideFolderBadge}
        linkPreviews={linkPreviews}
        onEdit={onEdit}
        onDelete={onDelete}
        onArchive={onArchive}
        onToggleHome={onToggleHome}
        onMove={onMove}
        onTaskToggle={onTaskToggle}
        onRestore={onRestore}
        isMenuOpen={isMenuOpen}
        toggleMenu={toggleMenu}
        index={index}
        coords={coords}
        setCoords={setCoords}
      />
    </div>
  );
};

export default memo(NoteCard, (prev, next) => (
  prev.id === next.id &&
  prev.title === next.title &&
  prev.content === next.content &&
  prev.isTrash === next.isTrash &&
  prev.isArchived === next.isArchived &&
  prev.showInHome === next.showInHome &&
  prev.folderId === next.folderId &&
  prev.isOverlay === next.isOverlay &&
  prev.hideFolderBadge === next.hideFolderBadge &&
  JSON.stringify(prev.tags) === JSON.stringify(next.tags) &&
  JSON.stringify(prev.linkPreviews) === JSON.stringify(next.linkPreviews)
));
