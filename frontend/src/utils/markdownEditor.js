/**
 * markdownEditor.js
 * Custom CodeMirror 6 extensions for the Quill note editor.
 *
 * Exports:
 *  - quillTheme           : EditorView.theme matching the cream (#f4eadc) aesthetic
 *  - quillMarkdownHighlight : syntaxHighlighting for headings, bold, italic, etc.
 *  - hideMarkdownSyntax   : ViewPlugin that hides syntax markers on non-active lines
 *  - lineWrap             : EditorView.lineWrapping convenience re-export
 */

import { EditorView, ViewPlugin, Decoration } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { taskLineInfo } from './markdownTaskList';

// ─── Cream Theme ────────────────────────────────────────────────────────────
export const quillTheme = EditorView.theme({
  // Root editor element — explicitly set the cream colour so @uiw's built-in
  // light theme (which injects background:#fff) can't win the specificity race.
  '&': {
    backgroundColor: '#f4eadc',
    fontSize: 'inherit',
    fontFamily: "'Lora', Georgia, serif",
    // intentionally no height:'100%' — the outer wrapper div handles scroll
  },

  // Editable content pane
  '.cm-content': {
    caretColor: '#e85d56',
    fontFamily: 'inherit',
    padding: '0',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
    // minHeight removed — let content grow naturally
  },

  // Remove the default blue focus ring
  '&.cm-focused': { outline: 'none !important' },

  // Individual text lines
  '.cm-line': {
    color: '#333',
    lineHeight: 'inherit',
    paddingLeft: '0',
    paddingRight: '0',
    overflowWrap: 'anywhere',
  },

  // Scrollable panel — no height, no overflow override; the outer wrapper
  // div (`overflow-y-auto overflow-x-hidden`) scrolls, so cm-scroller just shows all content.
  // `visible` beside `hidden` is illegal, so this computes to `auto` and can draw its own bar;
  // index.css hides that bar, because it re-wrapped every line mid-drag.
  '.cm-scroller': {
    fontFamily: "'Lora', Georgia, serif",
    overflowY: 'visible',
    overflowX: 'hidden',
  },

  // Text cursor
  '.cm-cursor': {
    borderLeftColor: '#e85d56',
    borderLeftWidth: '2px',
  },

  // Selection highlight — warm amber tint instead of default blue
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'rgba(200,140,80,0.18) !important',
  },

  // Active line — very subtle so it doesn't distract
  '.cm-activeLine': {
    backgroundColor: 'rgba(0,0,0,0.025)',
    borderRadius: '4px',
  },

  // Hide line-number gutter
  '.cm-gutters': { display: 'none' },

  // Placeholder text
  '.cm-placeholder': { color: '#a8a29e', fontStyle: 'normal' },

  // List markers (-, *, 1.) — warm terracotta accent
  '.cm-list-marker': {
    color: '#d97757 !important',
    fontWeight: '500',
  },
});

// ─── Markdown Typography Highlight Style ─────────────────────────────────────
export const quillMarkdownHighlight = syntaxHighlighting(
  HighlightStyle.define([
    // Headings — sizes scale down from h1 to h6
    { tag: tags.heading1, fontSize: '1.5em',   fontWeight: '700', color: '#1a1a1a', lineHeight: '1.3' },
    { tag: tags.heading2, fontSize: '1.25em',  fontWeight: '700', color: '#1a1a1a' },
    { tag: tags.heading3, fontSize: '1.125em', fontWeight: '600', color: '#2a2a2a' },
    { tag: tags.heading4, fontSize: '1em',     fontWeight: '600', color: '#2a2a2a' },
    { tag: tags.heading5,                        fontWeight: '600', color: '#2a2a2a' },
    { tag: tags.heading6,                        fontWeight: '600', color: '#2a2a2a' },

    // Inline emphasis
    { tag: tags.strong,        fontWeight: '700' },
    { tag: tags.emphasis,      fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through', color: '#9c9892' },

    // Inline code
    {
      tag: tags.monospace,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      backgroundColor: 'rgba(0,0,0,0.06)',
      borderRadius: '3px',
      padding: '1px 4px',
      fontSize: '0.9em',
    },

    // Links. The underline is the signal: colour alone on cream reads as "different text", not
    // "link". Both the visible name of `[name](address)` and a bare address get it.
    { tag: tags.link, color: '#d97757', textDecoration: 'underline', textUnderlineOffset: '2px', textDecorationThickness: '1px' },
    { tag: tags.url,  color: '#c4654a', textDecoration: 'underline', textUnderlineOffset: '2px', textDecorationThickness: '1px' },

    // Blockquote text
    { tag: tags.quote, color: '#78716c', fontStyle: 'italic' },

    // List markers and syntax marks (1., -, *, #) — warm terracotta accent
    { tag: tags.processingInstruction, color: '#d97757', fontWeight: '500' },

    // HTML / meta syntax — muted
    { tag: tags.meta,    color: '#a8a29e' },
    { tag: tags.comment, color: '#a8a29e', fontStyle: 'italic' },
  ])
);

// ─── Hide-Syntax Plugin ───────────────────────────────────────────────────────
// On any line where the cursor is NOT present, replace markdown syntax markers
// (##, **, *, ``, ~~) with an invisible widget so the rendered text looks clean.
// The moment the cursor enters that line, the raw markers reappear for editing.

const SYNTAX_MARKS = new Set([
  'HeaderMark',        // #, ##, ###, …
  'EmphasisMark',      // * and _ for italic / bold
  'CodeMark',          // ` backticks for inline code
  'LinkMark',          // [ ] ( ) in links
  'StrikethroughMark', // ~~ (GFM)
]);

/** Erases syntax markers without leaving anything in the text: a plain replace decoration
 *  (no widget). A widget whose element is `display:none` has no box for CodeMirror to measure,
 *  and a selection that starts on it — Ctrl+A starts on line 1's hidden `#`, which is hidden
 *  because the caret then sits at the end of the note — gets its highlight rectangle pushed a
 *  billion pixels above the text. Only the last line of the highlight stayed visible. */
const hiddenDecoration = Decoration.replace({});
const listMarkerDecoration = Decoration.mark({ class: 'cm-list-marker' });

export const hideMarkdownSyntax = ViewPlugin.fromClass(
  class {
    decorations;

    constructor(view) {
      this.decorations = this.buildDecorations(view);
    }

    update(update) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        // Text changed, user scrolled, or the background parser got further (a long note is parsed
        // bit by bit, and the parts it reaches later would otherwise keep their ## and ** showing
        // until the next edit) — always rebuild.
        this.decorations = this.buildDecorations(update.view);
        return;
      }
      if (update.selectionSet) {
        // Cursor moved — only rebuild if it crossed into a DIFFERENT LINE.
        // Horizontal cursor movement within the same line produces the exact
        // same decoration set, so we can safely skip those updates (~90 % of
        // all selectionSet events while the user is typing in prose).
        const prevLine = update.startState.doc
          .lineAt(update.startState.selection.main.head).number;
        const currLine = update.state.doc
          .lineAt(update.state.selection.main.head).number;
        if (prevLine !== currLine) {
          this.decorations = this.buildDecorations(update.view);
        }
      }
    }

    buildDecorations(view) {
      const { state } = view;
      const builder = new RangeSetBuilder();
      // Line number of the cursor's anchor position
      const cursorLine = state.doc.lineAt(state.selection.main.head).number;

      // Only iterate the visible viewport for performance
      syntaxTree(state).iterate({
        from: view.viewport.from,
        to:   view.viewport.to,
        enter(node) {
          const isListMark = node.name === 'ListMark';
          // The address half of `[name](address)` / `![alt](address)`. A bare address is its own
          // `URL` (or sits in an `Autolink`), so this check leaves it visible and lets the link
          // style show; it never hides the thing the reader is meant to click.
          const isDestination = node.name === 'URL'
            && (node.node.parent?.name === 'Link' || node.node.parent?.name === 'Image');
          if (!isListMark && !isDestination && !SYNTAX_MARKS.has(node.name)) return;

          const nodeLine = state.doc.lineAt(node.from);
          // A task's bullet and `[ ]` are replaced by the checkbox widget itself (markdownTaskList):
          // decorating them here would overlap that replacement
          const task = taskLineInfo(nodeLine.text);
          if (task && node.from >= nodeLine.from + task.indent.length && node.to <= nodeLine.from + task.prefixEnd) {
            return;
          }

          if (isListMark) {
            builder.add(node.from, node.to, listMarkerDecoration);
            return;
          }
          // Hide the marker on every line EXCEPT the one the cursor is on
          if (nodeLine.number !== cursorLine) {
            builder.add(node.from, node.to, hiddenDecoration);
          }
        },
      });

      return builder.finish();
    }
  },
  { decorations: v => v.decorations }
);

// ─── Line Wrap ────────────────────────────────────────────────────────────────
// Re-exported so callers can import everything from one place.
export const lineWrap = EditorView.lineWrapping;
