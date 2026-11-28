/**
 * markdownTaskList.js
 * Inline checkboxes for task-list lines (`- [ ] text` / `- [x] text`) in the note editor.
 *
 * The checkbox is only a rendering of plain markdown: the document keeps the `- [ ]` text, so the
 * note card, the search index and the agent read the same content as before. Every action is a
 * normal CodeMirror transaction, which means undo/redo (the toolbar pill and Mod-z), tab snapshots
 * and the editor's own history all cover it:
 *  - click the box                         → toggle  (`input.checkbox`)
 *  - drag the grip between blocks          → move    (`move.drop`, one transaction)
 *  - the toolbar's checkbox button         → insert  (`input.insert`)
 *
 * A task is always a whole line, so it can only be dropped in the gaps between blocks, never
 * inside a paragraph: see `collectGaps` / `moveTaskBlock`.
 */

import { Annotation, EditorState, Facet, Prec, RangeSetBuilder, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';

// ─── Drag choreography (per-editor switch; 'row' is the shipped default) ─────
//  - 'line'    : only a thin insertion line marks the drop (the original behaviour)
//  - 'reorder' : live reorder, the source row dimmed; no floating copy
//  - 'row'     : live reorder with the row itself lifted (a pixel copy of it, no card chrome,
//                source invisible as the landing hole) and the other rows sliding into place
// Facet values come from the extension tree, so a Compartment can switch it per editor.
export const taskDragMode = Facet.define({
  combine: (values) => (values.length ? values[values.length - 1] : 'row'),
});

// Tags the drag's own transactions, so the plugin does not tear down its drag halfway through
const taskDragInternal = Annotation.define();

// Tags only the live preview, not the drop. The preview is the drag rearranging the text under the
// pointer, not an edit of the note: reporting it to the app hands it a copy that is a moment old,
// and the editor writes that copy back as a whole-document change, which ends the drag mid-move.
export const taskDragPreview = Annotation.define();

// `- [ ] text` / `- [x] text`, the GFM task form (bullets and ordered items). A task needs a space
// (or the line end) after the closing bracket: `- [ ]word` is not a checkbox, same as GFM.
const TASK_RE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)\[([ xX])\](?:([ \t])|$)/;

const TASK_PREFIX = '- [ ] ';

// A line that starts a block of its own: task continuations stop here (a heading, a new list item,
// a quote, a fence…). Indentation is allowed, or a nested `- [ ]` would be swallowed by the task
// above it and the two would drag around as one block.
const BLOCK_START_RE = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|(?:[-*+]|\d+[.)])(?:[ \t]|$))/;

/** Info about a task-list line, or null when the line is not one. */
export const taskLineInfo = (text) => {
  const match = TASK_RE.exec(text);
  if (!match) return null;
  const [whole, indent, bullet, gap, mark] = match;
  return {
    indent,
    bullet,
    checked: mark !== ' ',
    prefixEnd: whole.length, // characters the `- [ ] ` marker occupies at the line start
    checkPos: indent.length + bullet.length + gap.length + 1, // the ` `/`x` inside the brackets
  };
};

// True for a `- [ ] text` line (used to keep the markdown-syntax hider out of the marker)
const isTaskLine = (text) => TASK_RE.test(text);

// The rendered `.cm-line` elements of a task block, in document order. Used to lift a pixel copy of
// the row out of the text (the row itself is an editor-owned DOM node and must stay in the flow).
const blockLineElements = (view, block) => {
  const lines = [];
  for (const el of view.contentDOM.querySelectorAll('.cm-line')) {
    const pos = view.posAtDOM(el, 0);
    if (pos >= block.from && pos <= block.to) lines.push(el);
  }
  return lines;
};

// ─── Widget: grip + checkbox ─────────────────────────────────────────────────

class TaskCheckbox extends WidgetType {
  constructor(info) {
    super();
    this.info = info;
  }

  // Only the tick can differ: the row it sits on is the editor's job, so the DOM survives every
  // edit (typing above the viewport, a live reorder) instead of being rebuilt for every checkbox
  // on screen. Positions are therefore resolved at event time, never captured here.
  eq(other) {
    return other.info.checked === this.info.checked;
  }

  toDOM(view) {
    const wrapper = document.createElement('span');
    wrapper.className = 'cm-task-widget';
    wrapper.contentEditable = 'false';

    const lineStart = (element) => {
      const line = element.closest('.cm-line');
      return line ? view.posAtDOM(line, 0) : null;
    };

    const grip = document.createElement('span');
    grip.className = 'cm-task-grip';
    grip.title = 'Drag to move this checkbox';
    grip.setAttribute('aria-hidden', 'true');
    grip.addEventListener('pointerdown', (event) => {
      const from = lineStart(grip);
      if (from !== null) view.plugin(taskListPlugin)?.startDrag(from, event);
    });

    const box = document.createElement('button');
    box.type = 'button';
    box.className = 'cm-task-check';
    if (this.info.checked) box.classList.add('is-checked');
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.info.checked));
    box.title = this.info.checked ? 'Mark as not done' : 'Mark as done';
    // Keep the caret in the text: clicking the box must not move it or blur the editor
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const from = lineStart(box);
      if (from !== null) toggleTask(view, from);
    });

    // A read-only view (the agent's "Before" note) gets the box, not a draggable-looking grip
    if (!view.state.readOnly) wrapper.append(grip);
    wrapper.append(box);
    return wrapper;
  }

  // The widget owns its pointer events (click toggles, drag moves); the editor must not move
  // the cursor or start a text selection from them.
  ignoreEvent() { return true; }
}

// ─── Decorations ─────────────────────────────────────────────────────────────

const doneLine = Decoration.line({ class: 'cm-task-done' });
// The strike lives on the text only. A `line-through` on the line itself also draws over the
// indent in front of the widget and the space behind it, which showed up as a stray dash to the
// left of the grip on nested checked rows.
const doneText = Decoration.mark({ class: 'cm-task-done-text' });
const dragSourceLine = Decoration.line({ class: 'cm-task-drag-source' });

// A line inside fenced/indented code is not a checkbox, even when its text looks like `- [ ]`.
// The syntax tree distinguishes it from a nested list item, which a line regex cannot.
const isCodeLine = (state, pos) => {
  let node = syntaxTree(state).resolveInner(pos, 1);
  for (; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
  }
  return false;
};

const buildTaskDecorations = (view) => {
  const { state } = view;
  const builder = new RangeSetBuilder();
  const first = state.doc.lineAt(view.viewport.from).number;
  const last = state.doc.lineAt(view.viewport.to).number;

  for (let number = first; number <= last; number++) {
    const line = state.doc.line(number);
    const info = taskLineInfo(line.text);
    if (!info || isCodeLine(state, line.from)) continue;

    const markerFrom = line.from + info.indent.length;
    const markerTo = line.from + info.prefixEnd;

    // Line decoration first: it is a point at line.from and sorts before the replace range
    if (info.checked) builder.add(line.from, line.from, doneLine);
    builder.add(markerFrom, markerTo, Decoration.replace({
      widget: new TaskCheckbox(info),
    }));
    // Skip an empty range (`- [x]` with nothing after it): RangeSetBuilder rejects from == to.
    if (info.checked && markerTo < line.to) builder.add(markerTo, line.to, doneText);
  }

  return builder.finish();
};

// Once a gap is taken, the pointer must pass the midpoint between the two gaps and keep going for
// this much before the rows move again. A hand that wobbles on a boundary should not make the list
// flip back and forth, but the margin has to stay small: rows are ~23 px, so a large value would
// make the next row only reachable from its very top edge.
const GAP_HYSTERESIS_PX = 3;

// Row slide: long enough to read as movement, short enough to keep up with the pointer
const SLIDE_MS = 220;
const SLIDE_EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

// Rows mid-slide from an auto-sink. A second tick on a row that is still moving cancels its slide
// and starts from the new place, so transforms never stack.
const sinkSlides = new WeakMap();

// Vertical breathing room on the lifted row copy. Without it the ghost is exactly one line tall
// (21.7px), so its background and shadow hug the glyphs and it reads as a sliver of text rather than
// a card you are holding. Padding is vertical only: the copy has to keep the column's width and wrap
// like the original. The grab offset is shifted by the same amount so the row does not jump down
// under the finger at pickup.
const CLONE_PAD_Y = 6;

const taskListPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.decorations = buildTaskDecorations(view);
    this.drag = null;
    this.scroller = null;
    this.frame = 0;
    this.gapGeom = null;
    this.onPointerMove = (event) => this.handlePointerMove(event);
    this.onPointerUp = (event) => this.handlePointerUp(event);
    this.onPointerCancel = () => this.cancelDrag();
    this.onWindowBlur = () => this.cancelDrag();
    this.onDragKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelDrag();
        return;
      }
      // Undo/redo mid-drag would rewind text the preview has not written to history yet
      if ((event.ctrlKey || event.metaKey) && /^[zy]$/i.test(event.key)) event.preventDefault();
    };
  }

  update(update) {
    if (update.docChanged || update.viewportChanged
        || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = buildTaskDecorations(update.view);
    }
    // An outside change (undo, agent edit) invalidates the block being dragged. The drag's own
    // transactions (live reorder) must not cancel it.
    if (this.drag && update.docChanged
        && !update.transactions.some((tr) => tr.annotation(taskDragInternal))) {
      this.clearDragDom();
    }
  }

  destroy() {
    this.clearDragDom();
  }

  // ── dragging ──

  startDrag(lineFrom, event) {
    if (this.drag || this.view.state.readOnly) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();

    const mode = this.view.state.facet(taskDragMode);
    const block = getTaskBlock(this.view.state, lineFrom);
    if (!block) return;
    const { doc } = this.view.state;
    const places = noteRows(this.view.state).places;
    if (places.length < 2) return;
    this.gapGeom = null;

    // Everything the drag needs to know about the note, read once: the block, every place it can
    // land at, and the text as it was. A preview is built from this, never from the last preview,
    // so hovers cannot pile moves on top of each other and the drop is one write.
    const origin = mode === 'line' ? null : {
      text: doc.toString(),
      state: this.view.state,
      lines: docLines(doc),
      block: { startLine: block.startLine, endLine: block.endLine },
      places,
      indent: lineIndent(doc, block.from),
      startsBlank: doc.toString().startsWith('\n'),
    };

    const marker = document.createElement('div');
    marker.className = 'cm-task-drop-line';
    marker.style.cssText = 'position:absolute;border-radius:999px;background:#e85d56;'
      + `height:${mode === 'line' ? 2 : 3}px;`
      + 'box-shadow:0 0 0 1px rgba(232,93,86,0.18);pointer-events:none;z-index:20;display:none;';
    this.view.dom.appendChild(marker);

    this.drag = {
      mode,
      block,
      origin,
      // The place the text on screen was built from, once a preview has been applied
      placeId: null,
      plan: null,
      // Line mode only: the gaps are rebuilt as the text changes
      gaps: mode === 'line' ? places : null,
      gapsDoc: this.view.state.doc,
      gapNow: null,
      marker,
      ghost: null,
      grab: null,
      firstLineText: null,
      slides: [],
      pointer: { y: event.clientY },
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      prevCursor: document.body.style.cursor,
      prevUserSelect: document.body.style.userSelect,
    };
    // B has no floating copy at all: the dimmed row and the rows making room are the feedback
    if (mode === 'row') this.drag.ghost = this.buildRowClone(block, event);

    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    this.view.dom.classList.add('cm-task-dragging');
    document.addEventListener('pointermove', this.onPointerMove, { passive: false });
    document.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('pointercancel', this.onPointerCancel);
    document.addEventListener('keydown', this.onDragKeyDown);
    window.addEventListener('blur', this.onWindowBlur);

    // 'row' lifts the row only once it really moves: pressing the grip must not blank it out
    if (mode !== 'row') this.view.dispatch({ effects: setTaskDrag.of(block) });
  }

  // Raw pointer events arrive faster than the screen refreshes, and the work below is geometry +
  // text: remember the newest position and do it once per frame instead of once per event.
  handlePointerMove(event) {
    const drag = this.drag;
    if (!drag) return;
    if (drag.pointerId !== undefined && event.pointerId !== drag.pointerId) return;

    // A release the page never saw (it happened over another window) still has to end the drag at
    // the pointer's last position, or the preview would stay frozen in the note.
    if (drag.moved && event.buttons === 0) {
      this.handlePointerUp({ clientY: event.clientY, pointerId: drag.pointerId });
      return;
    }

    drag.pointer = { y: event.clientY };
    if (!drag.moved) {
      const dx = Math.abs(event.clientX - drag.startX);
      const dy = Math.abs(event.clientY - drag.startY);
      if (dx < 3 && dy < 3) return;
      drag.moved = true;
      // A press alone changes nothing; the row is only lifted once the pointer really travels
      if (drag.mode === 'row') {
        this.view.dom.classList.add('cm-task-lifting');
        this.view.dispatch({ effects: setTaskDrag.of(drag.block) });
      }
    }

    event.preventDefault();
    this.scheduleFrame();
  }

  scheduleFrame() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.tick();
    });
  }

  // One pass over the current pointer position. Called on drop too, so the pointer's last position
  // always wins even if the rows have not caught up with it yet.
  tick() {
    const drag = this.drag;
    if (!drag || !drag.moved || this.view.destroyed) return;

    const { y } = drag.pointer;
    const scroll = this.autoScroll(y);
    // Only now is there a drag to show: on a plain press the copy stays hidden instead of
    // flashing at the editor's top-left corner
    if (drag.ghost) this.positionRowClone(y);

    if (drag.mode !== 'line') {
      let target = this.placeTarget(y);
      // Hysteresis: once a place is taken, the pointer must pass the midpoint between the two
      // places and keep going for GAP_HYSTERESIS_PX before the rows move again. A hand that wobbles
      // on the boundary therefore cannot make the list flip back and forth. Scrolling re-targets at
      // once.
      if (target && drag.placeId !== null && target.id !== drag.placeId && !scroll.scrolled) {
        const currentY = this.placeNowScreenY();
        if (currentY !== null && Math.abs(y - target.y) + 2 * GAP_HYSTERESIS_PX > Math.abs(y - currentY)) {
          target = null;
        }
      }
      // Move the text as the pointer crosses a place: the rows themselves make room. A place that
      // leads back to the text already on screen simply builds nothing, and is not remembered.
      if (target && target.id !== drag.placeId && this.applyLiveMove(drag, target.id)) {
        drag.placeId = target.id;
      }
      drag.marker.style.display = 'none';
    } else {
      let target = this.gapTarget(y);
      // Same hysteresis as the row drag, on the gap the line currently sits in
      if (target && drag.gapNow && target.gap.pos !== drag.gapNow.pos && !scroll.scrolled) {
        const currentY = this.gapNowScreenY();
        if (currentY !== null && Math.abs(y - target.y) + 2 * GAP_HYSTERESIS_PX > Math.abs(y - currentY)) {
          target = null;
        }
      }
      this.positionDropLine(target ? target.gap : null);
    }

    // Keep scrolling while the pointer rests near an edge, and re-target as the rows slide past it
    if (scroll.atEdge) this.scheduleFrame();
  }

  // Screen y of the gap the row sits in, for the hysteresis check: the gap on its own top edge,
  // which is where the row will go back to if it is moved nowhere
  placeNowScreenY() {
    const drag = this.drag;
    if (!drag) return null;
    const { doc } = this.view.state;
    return gapScreenY(this.view, { pos: doc.lineAt(drag.block.from).from });
  }

  // Screen y of the gap the line currently sits in, for the hysteresis check
  gapNowScreenY() {
    const drag = this.drag;
    if (!drag) return null;
    const { doc } = this.view.state;
    const lineFrom = doc.lineAt(drag.block.from).from;
    for (const { gap, y } of this.gapGeometry()) {
      if (gap && doc.lineAt(gap.pos).from === lineFrom) return y;
    }
    return null;
  }

  handlePointerUp(event) {
    const drag = this.drag;
    if (!drag) return;
    if (drag.pointerId !== undefined && event.pointerId !== drag.pointerId) return;

    drag.pointer = { y: event.clientY };

    if (drag.mode !== 'line') {
      // Catch up with wherever the pointer stopped, then land the whole drag as one undo step
      if (drag.moved) this.tick();
      // The copy has to outlive the commit: blank separators can move the row by a line, so its
      // landing spot is measured after the document has settled
      const clone = drag.ghost;
      drag.ghost = null;
      this.finishDrag();
      this.commitReorder(drag);
      if (clone) this.settleClone(clone, drag);
      return;
    }

    const gap = drag.moved ? this.gapAt(event.clientY) : null;
    const { block } = drag;
    this.finishDrag();
    if (gap) moveTaskBlock(this.view, block, gap);
  }

  // A cancelled drag (Escape, pointercancel) must not leave the note in the preview order: those
  // live moves were never written to history, so rewind them. An outside edit is different — there
  // the drag is simply dropped and the other change stays (see `update`).
  cancelDrag() {
    const drag = this.drag;
    if (!drag) return;
    const origin = drag.origin;
    const current = this.view.state.doc.toString();
    this.finishDrag();
    if (!origin || this.view.destroyed) return;
    // Notify the React value with the rewind, then restore the pre-drag history/selection.
    if (current !== origin.text) {
      const change = minimalChange(current, origin.text);
      if (change) {
        this.view.dispatch({
          changes: change,
          annotations: [taskDragInternal.of(true), Transaction.addToHistory.of(false)],
        });
      }
    }
    if (origin.state) this.view.setState(origin.state);
  }

  finishDrag() {
    const had = Boolean(this.drag);
    this.clearDragDom();
    if (had && !this.view.destroyed) {
      this.view.dispatch({ effects: setTaskDrag.of(null) });
    }
  }

  clearDragDom() {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    this.gapGeom = null;
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    drag.marker.remove();
    drag.ghost?.remove();
    for (const { animation } of drag.slides) animation.cancel();
    document.removeEventListener('pointermove', this.onPointerMove);
    document.removeEventListener('pointerup', this.onPointerUp);
    document.removeEventListener('pointercancel', this.onPointerCancel);
    document.removeEventListener('keydown', this.onDragKeyDown);
    window.removeEventListener('blur', this.onWindowBlur);
    document.body.style.cursor = drag.prevCursor;
    document.body.style.userSelect = drag.prevUserSelect;
    this.view.dom.classList.remove('cm-task-dragging');
    this.view.dom.classList.remove('cm-task-lifting');
  }

  // The drop targets of the document as it is *now*: a live reorder changes the text, so the list is
  // rebuilt when the document changes and reused for every frame in between.
  gapList() {
    const drag = this.drag;
    const { doc } = this.view.state;
    if (drag.gapsDoc !== doc) {
      drag.gaps = collectGaps(this.view.state);
      drag.gapsDoc = doc;
    }
    return drag.gaps;
  }

  // Screen y of the gaps on screen, measured once per (document, scroll position) instead of once
  // per gap per pointer event: `coordsAtPos` is a real measurement and there is one per gap.
  gapGeometry() {
    const { view } = this;
    const drag = this.drag;
    const { doc } = view.state;
    const scroller = this.scrollerOf();
    const scroll = scroller ? scroller.scrollTop : 0;
    const width = view.contentDOM.clientWidth;
    const height = view.contentDOM.clientHeight;
    const cached = this.gapGeom;
    if (cached && cached.doc === doc && cached.scroll === scroll
      && cached.width === width && cached.height === height) return cached.items;

    const items = [];
    if (drag?.origin) {
      // Every place of the snapshot, at the line it has in the text on screen now
      const { places } = drag.origin;
      for (let id = 0; id < places.length; id++) {
        const place = places[id];
        const index = this.placeIndex(place);
        const pos = index >= doc.lines ? doc.length : doc.line(index + 1).from;
        // Nothing off screen can be dropped on anyway
        if (pos < view.viewport.from || pos > view.viewport.to) continue;
        const y = gapScreenY(view, { pos });
        if (y !== null) items.push({ id, place, index, y });
      }
    } else {
      for (const gap of this.gapList()) {
        // Nothing off screen can be dropped on anyway
        if (gap.pos < view.viewport.from || gap.pos > view.viewport.to) continue;
        const y = gapScreenY(view, gap);
        if (y !== null) items.push({ gap, y });
      }
    }
    this.gapGeom = { doc, scroll, width, height, items };
    return items;
  }

  // 0-based index of the line a snapshot place sits above, in the text on screen. A place whose
  // line the block covers maps to the block's own top edge, where the gap it stands for is now.
  placeIndex(place) {
    const drag = this.drag;
    const plan = drag.plan;
    const index = plan
      ? plan.indexOf(place)
      : (place.end ? this.view.state.doc.lines : place.line - 1);
    return index < 0 ? drag.block.startLine - 1 : index;
  }

  // The rendered row whose layout box contains this screen y. CodeMirror may render the whole note
  // (the scroller is the outer wrapper), so this walks the line elements; every read after the
  // first comes from the same clean layout, which keeps a pointer frame cheap.
  rowAtY(clientY) {
    const content = this.view.contentDOM;
    const parent = content.offsetParent || content.parentElement;
    const base = parent
      ? parent.getBoundingClientRect().top + parent.clientTop - parent.scrollTop
      : content.getBoundingClientRect().top;
    for (const el of content.children) {
      if (!el.classList.contains('cm-line')) continue;
      const top = base + el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (clientY >= top && clientY < bottom) return el;
    }
    return null;
  }

  // The place under the pointer for a dragged row: the row under the pointer decides the side of it
  // (above or below its midpoint), and the nearest place past that edge wins. Direction beats
  // distance: the place nearest to a row's bottom edge is the one above it, which with a blank line
  // between two tasks is a no-op, so distance alone made the drag look stuck until the pointer had
  // crossed a whole second row.
  placeTarget(clientY) {
    const drag = this.drag;
    // The row can be dragged past the last line, where there is no text left to aim at. Clamping to
    // the text keeps the hole at the nearest end instead of freezing the list while the copy floats
    // over the rest of the page.
    const content = this.view.contentDOM.getBoundingClientRect();
    const pointerY = Math.min(Math.max(clientY, content.top), content.bottom - 1);
    let targetY;
    let edge = null;
    let dir = 0;

    // The row under the pointer, in layout coordinates. Not `elementFromPoint`: the rows are
    // sliding while they make room, so the row that looks like it is under the cursor can be a
    // different one from the row that actually is, and the places below are measured from layout.
    const row = this.rowAtY(pointerY);
    if (row && row.textContent.trim() !== '') {
      const top = rowTop(row);
      const height = row.offsetHeight;
      // Below the midpoint means "after this row": its bottom edge, and the place on that side
      dir = pointerY < top + height / 2 ? -1 : 1;
      edge = dir < 0 ? top : top + height;
      targetY = edge;
    } else if (row) {
      // A blank line is the separator that ends the block above it, so it is not a place of its
      // own: the place under the pointer there is the start of the next block, just below it
      dir = 1;
      edge = rowTop(row);
      targetY = edge;
    } else {
      // Pointer outside the painted page: fall back to CodeMirror's mapping
      const at = this.view.posAtCoords({ x: content.left + Math.min(12, content.width / 2), y: pointerY });
      if (at === null) return null;
      const coords = this.view.coordsAtPos(at, 1) || this.view.coordsAtPos(at, -1);
      if (!coords) return null;
      const fraction = (pointerY - coords.top) / Math.max(1, coords.bottom - coords.top);
      targetY = fraction < 0.5 ? coords.top : coords.bottom;
    }

    const items = this.gapGeometry();
    const own = drag.block.startLine - 1;
    const candidates = items.filter((item) =>
      // Its own place: picking the task up and putting it back changes nothing
      item.index !== own && gapAllowed(item.place, drag.origin.indent));

    let best = null;
    if (dir > 0) {
      for (const item of candidates) {
        if (item.y >= edge - 0.5 && (!best || item.y < best.y)) best = item;
      }
      // Nothing past this edge is a place: the block is already the last thing there is. Stay put.
      // Reaching back to the nearest place above instead made the last row hop every frame.
      if (!best) return null;
    } else if (dir < 0) {
      // "Above" means the top edge of the row the pointer is on, and only that row: the nearest
      // place further up is across the blank line, so a nudge inside the first task used to lift
      // the whole list past the heading.
      const onRow = items.some((item) => Math.abs(item.y - edge) < 0.5);
      if (onRow) {
        best = candidates.find((item) => Math.abs(item.y - edge) < 0.5) || null;
        // The row is no place for this block (its own line, or another list's depth): stay put
        if (!best) return null;
      }
    }
    if (!best) {
      let distance = Infinity;
      for (const item of candidates) {
        const d = Math.abs(item.y - targetY);
        if (d < distance) { distance = d; best = item; }
      }
    }
    return best;
  }

  // Line mode: the gap nearest the pointer
  gapTarget(clientY) {
    const content = this.view.contentDOM.getBoundingClientRect();
    const pointerY = Math.min(Math.max(clientY, content.top), content.bottom - 1);
    let best = null;
    let distance = Infinity;
    for (const item of this.gapGeometry()) {
      if (!item.gap) continue;
      const d = Math.abs(item.y - pointerY);
      if (d < distance) { distance = d; best = item; }
    }
    return best ? { gap: best.gap, y: best.y } : null;
  }

  gapAt(clientY) {
    return this.gapTarget(clientY)?.gap ?? null;
  }

  // The row itself, lifted: a pixel copy of the rendered lines (same font, checkbox and wrapping)
  // with no card chrome, grabbed where the pointer touched it. The document's own rows are hidden
  // while it is out, so this is the only visible copy and the hidden lines are the landing hole.
  buildRowClone(block, event) {
    const { view } = this;
    const contentStyle = getComputedStyle(view.contentDOM);
    const wrap = document.createElement('div');
    wrap.className = 'cm-task-clone';
    // A decorative copy: it must not be focusable or read out as a second copy of the task
    wrap.inert = true;
    wrap.setAttribute('aria-hidden', 'true');
    // Fixed layer: the editor's scroll column clips its overflow (overflow-x: hidden), which cuts
    // the shadow off flush at the text edges. A fixed box is not clipped by ancestor overflow, so
    // the whole shadow shows; it still uses viewport coordinates and stays under the pointer.
    wrap.style.cssText = 'position:fixed;left:0;top:0;display:none;pointer-events:none;z-index:60;'
      + 'will-change:transform;border-radius:6px;box-sizing:border-box;'
      + `padding:${CLONE_PAD_Y}px 0;`
      + `background:${paintedBackground(view.dom)};`
      + 'box-shadow:0 0 0 1px rgba(70,50,30,0.06), 0 7px 18px rgba(70,50,30,0.12), 0 2px 5px rgba(70,50,30,0.06);'
      + `font-family:${contentStyle.fontFamily};font-size:${contentStyle.fontSize};`
      + `line-height:${contentStyle.lineHeight};letter-spacing:${contentStyle.letterSpacing};`
      + `color:${contentStyle.color};`;
    // The text column's width: cloned lines then wrap exactly like the originals
    wrap.style.width = `${view.contentDOM.getBoundingClientRect().width}px`;

    const lines = blockLineElements(view, block);
    for (const line of lines) wrap.appendChild(line.cloneNode(true));
    // Inside the editor DOM, so the cloned grip/checkbox keep their generated theme styles
    view.dom.appendChild(wrap);

    // The copy only travels vertically: it stays in the row's own column instead of following the
    // pointer sideways out over the rest of the page.
    if (lines.length) {
      const rect = lines[0].getBoundingClientRect();
      // + CLONE_PAD_Y: the first line now starts that far inside the copy, so the grab offset has to
      // grow with it or the whole row would drop under the cursor the moment it lifts.
      this.drag.grab = { y: event.clientY - rect.top + CLONE_PAD_Y };
      this.drag.lockX = rect.left;
      this.drag.firstLineText = lines[0].textContent;
    }
    return wrap;
  }

  // The copy follows the pointer exactly, grab point under the cursor: that is what makes the row
  // feel picked up. The drop target is clamped separately, so the hole still reaches the end of the
  // list when the pointer goes past it.
  positionRowClone(clientY) {
    const drag = this.drag;
    if (!drag?.ghost || !drag.grab) return;
    if (drag.ghost.style.display === 'none') drag.ghost.style.display = 'block';
    const x = Math.round(drag.lockX ?? 0);
    const y = Math.round(clientY - drag.grab.y);
    drag.ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  // Let the lifted row settle into the hole instead of vanishing under the cursor: the real row is
  // already visible, so the copy lands on top of it and fades. Measured after the commit, because a
  // blank separator can move the row by a line.
  settleClone(clone, drag) {
    // Never lifted (a plain press on the grip, or a click): nothing to animate
    if (clone.style.display === 'none') {
      clone.remove();
      return;
    }
    const from = clone.getBoundingClientRect();
    // Compare text-to-text: the copy's border box starts CLONE_PAD_Y above its first line, so using
    // from.top here would bias every distance by the padding and could pick the wrong row.
    const fromTextTop = from.top + CLONE_PAD_Y;
    let best = null;
    for (const el of this.view.contentDOM.querySelectorAll('.cm-line')) {
      if (!drag.firstLineText || !el.textContent.startsWith(drag.firstLineText)) continue;
      const rect = el.getBoundingClientRect();
      const distance = Math.abs(rect.top - fromTextTop);
      if (!best || distance < best.distance) best = { rect, distance };
    }
    const fade = () => clone.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140 })
      .finished.then(() => clone.remove(), () => clone.remove());
    if (!best) {
      fade();
      setTimeout(() => clone.remove(), 200);
      return;
    }
    // The copy is a fixed layer on the editor element, so both ends of the settle are viewport
    // coordinates. `top` is offset by the copy's own padding: landing its border box on the row's
    // top would put its text CLONE_PAD_Y below the row's text, so the last frame snapped down and
    // read as a shake before the fade.
    const landed = `translate3d(${Math.round(best.rect.left)}px, ${Math.round(best.rect.top - CLONE_PAD_Y)}px, 0)`;
    clone.animate(
      [
        { transform: clone.style.transform, opacity: 1, offset: 0 },
        { transform: landed, opacity: 1, offset: 0.6 },
        { transform: landed, opacity: 0, offset: 1 },
      ],
      { duration: SLIDE_MS, easing: SLIDE_EASE },
    ).finished.then(() => clone.remove(), () => clone.remove());
    // The promise above is the normal path; this is a guarantee the copy never outlives the drop
    setTimeout(() => clone.remove(), SLIDE_MS + 80);
  }

  // Live reorder: the text moves now (no history), so the rows make room exactly like a sortable
  // list. The text is the snapshot plus this one place, so the blank separators are already in the
  // preview and nothing piles up: a hover that leads nowhere builds the same text and is skipped.
  applyLiveMove(drag, placeId) {
    const { origin } = drag;
    const place = origin?.places[placeId];
    if (!place) return false;
    const plan = buildPlacement(origin, place);
    if (!plan) return false;
    const change = minimalChange(this.view.state.doc.toString(), plan.text);
    if (!change) return false;

    const lifted = drag.block;
    const height = drag.mode === 'row' ? blockPixelHeight(this.view, lifted) : 0;
    drag.plan = plan;
    drag.block = plan.block;
    this.view.dispatch({
      changes: change,
      selection: { anchor: plan.anchor },
      annotations: [taskDragInternal.of(true), taskDragPreview.of(true), Transaction.addToHistory.of(false)],
      effects: setTaskDrag.of(plan.block),
    });
    if (drag.mode === 'row') this.slideRows(drag, lifted, height);
    return true;
  }

  // The rows that sat between the old and the new place slide there, so the document reads as rows
  // making room instead of jumping. A whole-line move shifts them by exactly the lifted block's
  // height, so this needs no layout read after the change (the height map is stale by then).
  slideRows(drag, lifted, height) {
    const { view } = this;
    const { doc } = view.state;

    // Rows still on their way keep that animation, so a row crossed again continues from where it
    // looks instead of restarting (that restart is what made the list bounce on quick crossings).
    // Matched by text: CodeMirror may hand the same content a fresh line element.
    const moving = new Map();
    for (const slide of drag.slides) {
      const running = slide.animation.playState === 'running' || slide.animation.playState === 'pending';
      const progress = running ? slide.animation.effect.getComputedTiming().progress : null;
      if (progress === null) {
        slide.animation.cancel();
        continue;
      }
      // CodeMirror may have given this content a fresh element: the pixel offset still belongs to
      // the row's text, but the old element must not keep the transform
      const still = slide.el.isConnected
        && doc.lineAt(view.posAtDOM(slide.el, 0)).text === slide.text;
      if (!still) slide.animation.cancel();
      const leftover = { slide, remaining: slide.start * (1 - progress), keep: still };
      const list = moving.get(slide.text);
      if (list) list.push(leftover);
      else moving.set(slide.text, [leftover]);
    }
    drag.slides = [];

    const count = lifted.endLine - lifted.startLine + 1;
    const from = lifted.startLine;
    const to = drag.block.startLine;
    // Rows the block jumped over: their old numbers, and which way they move
    const downward = to > from;
    const first = downward ? lifted.endLine + 1 : to;
    const last = downward ? to + count - 1 : from - 1;

    // Nothing to slide this time: the rows already on their way simply carry on
    if (to === from || last < first) {
      for (const list of moving.values()) {
        for (const { slide, keep } of list) if (keep) drag.slides.push(slide);
      }
      return;
    }
    const shift = downward ? -count : count;
    // Rows move up when the block moves down, and the other way round: start each one where it was
    const dy = downward ? height : -height;

    const vpFirst = doc.lineAt(view.viewport.from).number;
    const vpLast = doc.lineAt(view.viewport.to).number;
    for (let old = first; old <= last; old++) {
      const number = old + shift;
      if (number < vpFirst || number > vpLast) continue;
      const line = doc.line(number);
      const { node } = view.domAtPos(line.from, 1);
      const anchor = node.nodeType === 3 ? node.parentElement : node;
      const el = anchor?.closest?.('.cm-line');
      if (!el) continue;

      let start = dy;
      const list = moving.get(line.text);
      const previous = list && list.shift();
      if (previous) {
        start += previous.remaining;
        previous.slide.animation.cancel();
      }
      drag.slides.push({
        el,
        text: line.text,
        start,
        animation: el.animate(
          [{ transform: `translateY(${start}px)` }, { transform: 'translateY(0)' }],
          { duration: SLIDE_MS, easing: SLIDE_EASE },
        ),
      });
    }
    // Rows outside this crossing's range are not moving in the document, so their own slide stands
    for (const list of moving.values()) {
      for (const { slide, keep } of list) if (keep) drag.slides.push(slide);
    }
  }

  // One undo step for the whole drag. The preview never enters history: the pre-drag text goes back
  // as an ordinary edit, so the note and the copy the app keeps never disagree, and then the drop
  // is written as the whole text in one history step. A small diff against the pre-drag text cannot
  // be used here: if the app's copy lands between the rewind and the write, that diff is spliced
  // into the wrong text and the drop ends up as a leftover preview.
  //
  // The text on screen is already the drop: every preview was the snapshot with the block at one
  // place, separators included, so there is nothing to add here.
  commitReorder(drag) {
    const view = this.view;
    if (view.destroyed) return;
    const origin = drag.origin;
    if (!origin) return;
    const finalText = view.state.doc.toString();

    // Nothing moved: the preview ended where it started, so only the caret needs putting back
    if (finalText === origin.text) {
      view.dispatch({ selection: origin.state.selection });
      return;
    }

    // The caret belongs on the moved task, at the end of its marker
    const line = view.state.doc.lineAt(Math.min(drag.block.from, view.state.doc.length));
    const info = taskLineInfo(line.text);
    const anchor = info ? line.from + Math.min(info.prefixEnd, line.text.length) : line.from;

    const rewind = minimalChange(finalText, origin.text);
    if (rewind) {
      view.dispatch({
        changes: rewind,
        annotations: [taskDragInternal.of(true), Transaction.addToHistory.of(false)],
      });
    }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: finalText },
      selection: { anchor: Math.min(anchor, finalText.length) },
      annotations: [taskDragInternal.of(true), isolateHistory.of('full')],
      userEvent: 'move.drop',
      scrollIntoView: true,
    });
  }

  positionDropLine(gap) {
    const drag = this.drag;
    if (!drag) return;
    const y = gap ? gapScreenY(this.view, gap) : null;
    if (y === null) {
      drag.marker.style.display = 'none';
      return;
    }
    const root = this.view.dom.getBoundingClientRect();
    const content = this.view.contentDOM.getBoundingClientRect();
    drag.marker.style.display = 'block';
    drag.marker.style.top = `${Math.round(y - root.top)}px`;
    drag.marker.style.left = `${Math.round(content.left - root.left)}px`;
    drag.marker.style.width = `${Math.round(content.width)}px`;
  }

  scrollerOf() {
    if (!this.scroller || !this.scroller.isConnected) this.scroller = this.view.dom.closest('.editor-scrollbar');
    return this.scroller;
  }

  // Scroll one step when the pointer rests near an edge, and say whether it moved (a scroll moves
  // the rows under a still pointer, so the target really has changed) and whether to keep going.
  autoScroll(clientY) {
    const scroller = this.scrollerOf();
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return { scrolled: false, atEdge: false };

    const rect = scroller.getBoundingClientRect();
    const edge = 56;
    const step = 14;
    const before = scroller.scrollTop;
    const atTop = clientY < rect.top + edge;
    const atBottom = clientY > rect.bottom - edge;
    if (atTop) scroller.scrollTop -= step;
    else if (atBottom) scroller.scrollTop += step;
    return {
      scrolled: scroller.scrollTop !== before,
      atEdge: (atTop && scroller.scrollTop > 0) || (atBottom && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight),
    };
  }
}, { decorations: (plugin) => plugin.decorations });

// ─── Dragged-block highlight ─────────────────────────────────────────────────

const setTaskDrag = StateEffect.define();

const buildDragDecorations = (state, block) => {
  const { doc } = state;
  const first = doc.lineAt(block.from).number;
  const last = doc.lineAt(block.to).number;
  const decorations = [];
  for (let number = first; number <= last; number++) {
    decorations.push(dragSourceLine.range(doc.line(number).from));
  }
  return Decoration.set(decorations);
};

const taskDragField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setTaskDrag)) {
        return effect.value ? buildDragDecorations(tr.state, effect.value) : Decoration.none;
      }
    }
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// ─── Geometry ────────────────────────────────────────────────────────────────

// The editor paints no background of its own (the note card does), so a lifted row needs the colour
// of the nearest ancestor that actually paints — otherwise the copy is see-through.
const paintedBackground = (el) => {
  for (let node = el; node; node = node.parentElement) {
    const match = /^rgba?\(([^)]+)\)$/.exec(getComputedStyle(node).backgroundColor);
    if (!match) continue;
    const [r, g, b, alpha = 1] = match[1].split(',').map(Number);
    if (alpha > 0) return `rgb(${r}, ${g}, ${b})`;
  }
  return '#ffffff';
};

// Top of a rendered row in screen coordinates, from its layout position. Transforms are ignored,
// which matters because the rows are sliding while the gaps are measured; a rect would include the
// slide and move every gap under the pointer.
const rowTop = (el) => {
  const parent = el.offsetParent || el.parentElement;
  if (!parent) return el.getBoundingClientRect().top;
  return parent.getBoundingClientRect().top + parent.clientTop + el.offsetTop - parent.scrollTop;
};

// Screen y of the gap before `gap.pos` (or after the last line, for the document end), read from
// the rendered rows. CodeMirror's own height map can lag a frame behind a live move (it refreshes
// on the next measure), which would misplace every gap right after a crossing.
const gapScreenY = (view, gap) => {
  const { doc } = view.state;
  const atEnd = gap.pos >= doc.length;
  const line = doc.lineAt(atEnd ? doc.length : gap.pos);
  const { node } = view.domAtPos(line.from, 1);
  const anchor = node.nodeType === 3 ? node.parentElement : node;
  const el = anchor?.closest?.('.cm-line');
  if (!el) return null;
  return atEnd ? rowTop(el) + el.offsetHeight : rowTop(el);
};

// ─── Sliding rows ────────────────────────────────────────────────────────────

// Pixel height of the rows being lifted, taken from the rendered rows before the change. A
// whole-line move shifts every row in between by exactly this much.
const blockPixelHeight = (view, block) => {
  const { doc } = view.state;
  let height = 0;
  for (let number = block.startLine; number <= block.endLine; number++) {
    height += view.lineBlockAt(doc.line(number).from).height;
  }
  return height;
};

// The rendered row for a line number, if CodeMirror currently has it on screen.
const lineRow = (view, number) => {
  const { doc } = view.state;
  if (number < 1 || number > doc.lines) return null;
  const { node } = view.domAtPos(doc.line(number).from, 1);
  const anchor = node.nodeType === 3 ? node.parentElement : node;
  return anchor?.closest?.('.cm-line') || null;
};

// Height of a run of lines. Rendered rows are exact; off-screen ones fall back to the height map,
// which is only an estimate until CodeMirror measures them. Either way the animation lands on 0,
// so an inexact start reads as a slightly shorter slide, never a jump at the end.
const rowsPixelHeight = (view, from, to) => {
  let height = 0;
  for (let number = from; number <= to; number++) {
    const row = lineRow(view, number);
    const measured = row ? row.offsetHeight : 0;
    height += measured || view.lineBlockAt(view.state.doc.line(number).from).height;
  }
  return height;
};

// One row's share of an auto-sink: start `dy` away from its final place and ease home.
const slideIntoPlace = (row, dy) => {
  if (!row || !dy) return;
  const running = sinkSlides.get(row);
  if (running) running.cancel();
  const animation = row.animate(
    [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
    { duration: SLIDE_MS, easing: SLIDE_EASE },
  );
  sinkSlides.set(row, animation);
  const forget = () => { if (sinkSlides.get(row) === animation) sinkSlides.delete(row); };
  animation.finished.then(forget, forget);
};

// An auto-sink moves two groups: the block itself travels down over the rows it passed, and those
// rows rise by the block's height. Both are already in their final document order when this runs,
// so only the transform animates — no text reflows, no intermediate state to undo.
// `start` and `count` are the block's old first line and size; `tail` is its new last line.
const animateSink = (view, { start, count, tail, blockHeight, betweenHeight }) => {
  const blockStart = tail - count + 1;
  for (let number = blockStart; number <= tail; number++) {
    slideIntoPlace(lineRow(view, number), -betweenHeight);
  }
  // The rows it jumped over now sit exactly where the block used to begin.
  for (let number = start; number < blockStart; number++) {
    slideIntoPlace(lineRow(view, number), blockHeight);
  }
};

// ─── Blocks and gaps ─────────────────────────────────────────────────────────

// A task owns its line plus any plain continuation lines (not another block)
const getTaskBlock = (state, lineFrom) => {
  const row = noteRows(state).rowAt(state.doc.lineAt(lineFrom).number);
  if (!row) return null;
  return { from: row.from, to: row.to, startLine: row.number, endLine: row.endLine };
};

// End of the Markdown list item that owns this line, including nested lists and continuations.
const listItemEnd = (state, lineFrom) => {
  let node = syntaxTree(state).resolveInner(lineFrom, 1);
  for (; node; node = node.parent) {
    if (node.name === 'ListItem') return node.to;
  }
  return null;
};

// End of the fenced/indented code block that owns this line.
const codeBlockEnd = (state, lineFrom) => {
  let node = syntaxTree(state).resolveInner(lineFrom, 1);
  for (; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return node.to;
  }
  return null;
};

// A line that starts a list item, so a task can sit beside it without a blank line in between
const LIST_LINE_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
const isListLine = (text) => LIST_LINE_RE.test(text);

// The marker a new sibling task should use: the same indent and bullet as the current item.
const LIST_PREFIX_RE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)/;
const taskPrefixFor = (text) => {
  const task = taskLineInfo(text);
  if (task) return `${task.indent}${task.bullet} [ ] `;
  const list = LIST_PREFIX_RE.exec(text);
  return list ? `${list[1]}${list[2]} [ ] ` : TASK_PREFIX;
};

// Indent (in columns) of the line starting at `pos`
const lineIndent = (doc, pos) => {
  if (pos >= doc.length) return 0;
  const lead = /^[ \t]*/.exec(doc.lineAt(pos).text)[0];
  return lead.replace(/\t/g, '    ').length;
};

// Prose after a task needs a blank line, or markdown reads it as a lazy continuation of the list
// item. Another list item needs none: that is what keeps a task moved to the end of a list inside
// that list instead of splitting it in two. (Prose *before* a task needs no separator: a bullet
// list can interrupt a paragraph.)
const needsBlank = (text) => text !== null && text.trim() !== '' && !isListLine(text);

// A gap that sits after a list's blank separator still means "append to that list": go back over
// the blank line(s) so the task lands directly under the last item instead of after the gap.
const joinListAbove = (lines, index) => {
  let at = index;
  while (at > 0 && lines[at - 1].trim() === '') at--;
  return at < index && at > 0 && isListLine(lines[at - 1]) ? at : index;
};

// ─── The note's rows ─────────────────────────────────────────────────────────

// The note read as rows, once per version of the text. A row is a task line plus the plain lines
// that continue it; the deeper tasks under it are not part of the row, because dragging a row moves
// the row and not its sub-list.
//
// The places a block can be dropped at are read here too, so the drag, the drop and the block itself
// all come from one reading of the note instead of three walks with their own rules.
const rowsCache = new WeakMap();

function readRow(state, number) {
  const { doc } = state;
  const line = doc.line(number);
  const info = taskLineInfo(line.text);
  let endLine = number;
  for (let n = number + 1; n <= doc.lines; n++) {
    const next = doc.line(n);
    if (!next.text.trim() || BLOCK_START_RE.test(next.text)) break;
    endLine = n;
  }
  return {
    number,
    from: line.from,
    to: doc.line(endLine).to,
    endLine,
    // Columns, so four spaces and a tab agree: the drag compares these between rows
    indent: lineIndent(doc, line.from),
    // Characters, which is the unit the nested-line walks use
    indentWidth: info.indent.length,
  };
}

function noteRows(state) {
  const { doc } = state;
  const cached = rowsCache.get(doc);
  if (cached) return cached;

  if (!doc.length) {
    const model = {
      doc,
      rows: [],
      lists: [],
      places: [{ pos: 0, indent: 0, line: 1, end: true }],
      rowAt: () => null,
    };
    rowsCache.set(doc, model);
    return model;
  }

  const rows = [];
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    // A code line renders no checkbox, so it is never a row
    if (isTaskLine(line.text) && !isCodeLine(state, line.from)) rows.push(readRow(state, number));
  }
  const rowAtLine = new Map(rows.map((row) => [row.number, row]));

  // Every place a block can be inserted: before a top-level block, between the items of any list (at
  // any depth, so nested tasks stay in their nested list), and the document end. Nothing lands
  // inside a paragraph. Each place carries the indent of the line it sits on; a task only fills
  // places at its own indent (see `gapAllowed`). A blank line is not a place: it is the separator
  // that ends the block above it, so the block above keeps it.
  const places = [];
  const seen = new Map();
  const addPlace = (pos, indent = lineIndent(doc, pos), end = false) => {
    if (pos < 0 || pos > doc.length) return;
    const key = `${pos}:${indent}`;
    const existing = seen.get(key);
    if (existing) {
      // The end of the note can be the same spot as the place after the last list (a trailing
      // newline makes both sit at doc.length): it still means "after everything", not "before the
      // last line", so keep the end flag.
      if (end) existing.end = true;
      return;
    }
    // `line` is the line whose top the gap sits on; `end` is the place after the last line,
    // where there is no line below it
    const place = { pos, indent, line: doc.lineAt(pos).number, end };
    seen.set(key, place);
    places.push(place);
  };

  // Every task line is a place at its own indentation, even when the markdown parser does not call
  // it a list item (extra indentation, or a list continuation)
  for (const row of rows) addPlace(row.from, row.indent);

  const lists = [];
  const readList = (node) => {
    const list = { indent: 0, items: [], lastLine: null, afterPos: 0 };
    for (let item = node.firstChild; item; item = item.nextSibling) {
      if (item.name !== 'ListItem') continue;
      const indent = lineIndent(doc, item.from);
      // Nested lists hold their own places, at their own depth
      for (let child = item.firstChild; child; child = child.nextSibling) {
        if (child.name === 'BulletList' || child.name === 'OrderedList') readList(child);
      }
      const row = rowAtLine.get(doc.lineAt(item.from).number);
      if (row) list.items.push(row);
      list.lastLine = doc.lineAt(item.to);
      list.indent = indent;
    }
    // The place right after the list, so a task can become its last item without leaving the list
    if (list.lastLine) {
      list.afterPos = Math.min(list.lastLine.to + 1, doc.length);
      addPlace(list.afterPos, list.indent);
    }
    lists.push(list);
  };

  const tree = syntaxTree(state);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'BulletList' || node.name === 'OrderedList') readList(node);
    else addPlace(node.from, 0);
  }
  // A document that starts with blank lines has no node at the very start
  addPlace(0, 0);
  addPlace(doc.length, 0, true);

  const model = {
    doc,
    rows,
    lists,
    places: places.sort((a, b) => a.pos - b.pos),
    rowAt: (lineNumber) => rowAtLine.get(lineNumber) || null,
  };
  rowsCache.set(doc, model);
  return model;
}

const collectGaps = (state) => noteRows(state).places;

// A task only fills gaps at its own indent: a small drag can never yank a nested task out of its
// list, and a top-level task never lands between nested items.
const gapAllowed = (gap, indent) => gap.indent === indent;

// Smallest change between two versions of the text, so the undo step and the reparse stay small
const minimalChange = (prev, next) => {
  let start = 0;
  const maxStart = Math.min(prev.length, next.length);
  while (start < maxStart && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  if (start === endPrev && start === endNext) return null;
  return { from: start, to: endPrev, insert: next.slice(start, endNext) };
};

// The text lines of a document, as an array
const docLines = (doc) => {
  const lines = [];
  for (let number = 1; number <= doc.lines; number++) lines.push(doc.line(number).text);
  return lines;
};

// Where a task block lands when moved into a gap: the text, the change to apply and the block's new
// range. Returned (not applied) so the line preview can show it.
const buildMove = (doc, block, gap, separators = true, options = {}) => {
  const { stripLeadingBlank = false } = options;
  const lines = docLines(doc);

  const startIdx = block.startLine - 1;
  const count = block.endLine - block.startLine + 1;
  if (startIdx < 0 || startIdx + count > lines.length) return null;

  const moving = lines.slice(startIdx, startIdx + count);
  if (!taskLineInfo(moving[0])) return null;

  const target = gap.pos >= doc.length ? lines.length : doc.lineAt(gap.pos).number - 1;

  // Dropping on itself — above, inside, or in the gap right below (blank lines included) — is a no-op
  const isOwnPlace = (index) => {
    if (index >= startIdx && index <= startIdx + count) return true;
    let above = index - 1;
    while (above >= startIdx + count && lines[above].trim() === '') above--;
    return above === startIdx + count - 1;
  };
  if (isOwnPlace(target)) return null;

  lines.splice(startIdx, count);
  // A block with a blank line on both sides leaves two blank lines behind when it is lifted: the
  // two separators become neighbours. Keep one, so a move never grows the note by an empty line.
  let seam = 0;
  if (startIdx > 0 && startIdx < lines.length
    && lines[startIdx - 1].trim() === '' && lines[startIdx].trim() === '') {
    lines.splice(startIdx, 1);
    seam = 1;
  }
  const insertAt = target > startIdx ? target - count - seam : target;

  const piece = moving.slice();
  const at = separators ? joinListAbove(lines, insertAt) : insertAt;
  if (separators) {
    // Prose directly *after* a task would be read as a lazy continuation of that item, so it needs
    // a blank line. Prose *above* a task does not: a bullet list can interrupt a paragraph, so the
    // task sits straight under it and no space is invented between the prose and the list.
    // The line after the gap, past the blank separator that joining the list above swallows
    const next = insertAt < lines.length ? lines[insertAt] : null;
    if (needsBlank(next)) piece.push('');
  }

  // Joining the list above replaces the blank separator with the task (the gap is still one line)
  lines.splice(at, insertAt - at, ...piece);

  // A task that was at the very top can leave its separator blank behind as a leading blank.
  // Remove it unless the note originally started with one.
  let blockIdx = at;
  if (stripLeadingBlank && lines.length > 1 && lines[0].trim() === '') {
    lines.shift();
    blockIdx = Math.max(0, blockIdx - 1);
  }

  const nextText = lines.join('\n');
  const change = minimalChange(doc.toString(), nextText);
  if (!change) return null;

  let from = 0;
  for (let i = 0; i < blockIdx; i++) from += lines[i].length + 1;
  let to = from;
  for (let i = blockIdx; i < blockIdx + count; i++) {
    to += lines[i].length + (i < blockIdx + count - 1 ? 1 : 0);
  }
  const info = taskLineInfo(lines[blockIdx]) || taskLineInfo(moving[0]);
  const anchor = from + Math.min(info.prefixEnd, lines[blockIdx].length);

  return { change, nextText, anchor, from, to, startLine: blockIdx + 1, endLine: blockIdx + count };
};

// The whole note with the dragged block at one place, built from the snapshot taken when the drag
// began and nothing else. Every hover is this same build with a different place, so previews never
// stack on each other, the blank separator is part of the preview instead of appearing at the drop,
// and the drop is simply the last preview written once.
//
// Returns the text, the block's range and caret position in it, and where each place of the
// snapshot sits in that text: `indexOf` gives a 0-based line index, or -1 when the block itself is
// on that place. The document-end place maps to `lines.length` (append after the last line).
const buildPlacement = (origin, place) => {
  const { lines: originLines, block } = origin;
  const start = block.startLine - 1;
  const count = block.endLine - block.startLine + 1;
  const moving = originLines.slice(start, start + count);

  // The block lifted out: the rows below it move up by its size
  const lines = originLines.slice(0, start).concat(originLines.slice(start + count));

  // A block with a blank line on both sides leaves two blanks behind: keep one between them
  let seam = -1;
  if (start > 0 && start < lines.length
    && lines[start - 1].trim() === '' && lines[start].trim() === '') {
    lines.splice(start, 1);
    seam = start;
  }

  // Where the block goes, in the lifted note
  let at;
  if (place.end) at = lines.length;
  else {
    const before = place.line - 1;
    // A place inside the block is the block's own: there is nothing to move
    if (before >= start && before <= start + count - 1) return null;
    at = before < start ? before : before - count;
    if (seam >= 0) {
      if (at === seam) return null;
      if (at > seam) at -= 1;
    }
  }

  // A gap just under a list means "append to that list": go back over the blank separator so the
  // task lands under the last item instead of starting a second list after it
  at = joinListAbove(lines, at);

  const piece = moving.slice();
  const next = at < lines.length ? lines[at] : null;
  // Prose directly after a task reads as part of that item, so one blank line separates them.
  // Prose above a task needs none: a bullet list can interrupt a paragraph.
  if (needsBlank(next)) piece.push('');

  lines.splice(at, 0, ...piece);

  // A block that was at the very top can leave its separator behind as a leading blank
  let blockIndex = at;
  let stripped = false;
  if (!origin.startsBlank && lines.length > 1 && lines[0].trim() === '') {
    lines.shift();
    blockIndex = Math.max(0, blockIndex - 1);
    stripped = true;
  }

  // Where each line of the snapshot is now. The block's own lines are gone (-1), and so is a
  // blank the seam swallowed. Lines from the insertion down move by the piece's size.
  const lineMap = [];
  for (let index = 0; index < originLines.length; index++) {
    if (index >= start && index <= start + count - 1) { lineMap.push(-1); continue; }
    if (seam >= 0 && index === start + count) { lineMap.push(-1); continue; }
    let mapped = index < start ? index : index - count - (seam >= 0 && index > start + count ? 1 : 0);
    if (mapped >= at) mapped += piece.length;
    if (stripped) mapped -= 1;
    lineMap.push(mapped);
  }

  const starts = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const last = blockIndex + count - 1;
  const from = starts[blockIndex];
  const to = starts[last] + lines[last].length;
  const info = taskLineInfo(lines[blockIndex]);

  return {
    text: lines.join('\n'),
    lines,
    at,
    block: { startLine: blockIndex + 1, endLine: blockIndex + count, from, to },
    anchor: from + Math.min(info ? info.prefixEnd : 0, lines[blockIndex].length),
    indexOf: (p) => (p.end ? lines.length : lineMap[p.line - 1]),
  };
};

// Move a whole task block into a gap, as one transaction: undo puts it back in one step, and the
// card/search/agent see a normal task list afterwards.
const moveTaskBlock = (view, block, gap) => {
  const doc = view.state.doc;
  const plan = buildMove(doc, block, gap, true, { stripLeadingBlank: !doc.toString().startsWith('\n') });
  if (!plan) return;
  view.dispatch({
    changes: plan.change,
    selection: { anchor: plan.anchor },
    annotations: isolateHistory.of('full'),
    userEvent: 'move.drop',
    effects: setTaskDrag.of(null),
    scrollIntoView: true,
  });
};

// ─── Actions ─────────────────────────────────────────────────────────────────

// Leading whitespace of any line, task or not.
const indentWidth = (text) => /^[ \t]*/.exec(text)[0].length;

// Last line of the item's own sub-tree: its nested tasks and their continuation lines. A blank
// line, a sibling, or any other block at the item's level ends it, so two lists separated by a
// blank line (or prose) never merge.
const subtreeEnd = (doc, number, width) => {
  let end = number;
  for (let n = number + 1; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    if (text.trim() === '') break;
    const deeper = indentWidth(text) > width;
    const task = taskLineInfo(text);
    if (task ? !deeper : (!deeper && BLOCK_START_RE.test(text))) break;
    end = n;
  }
  return end;
};

// The end of the list this row belongs to: walk the siblings at the SAME indent (each taking its
// sub-tree along), stopping at the first thing that isn't one. Returns null when the row is last.
const listTail = (doc, line, width) => {
  const end = subtreeEnd(doc, line.number, width);
  let last = end;
  for (let n = end + 1; n <= doc.lines; n = last + 1) {
    const text = doc.line(n).text;
    const next = taskLineInfo(text);
    if (!next || indentWidth(text) !== width) break;
    last = subtreeEnd(doc, n, width);
  }
  return last > end ? last : null;
};

// Flip one line's own mark, leaving everything else untouched.
const flipMark = (text, checked) => {
  const info = taskLineInfo(text);
  if (!info) return text;
  return text.slice(0, info.checkPos) + (checked ? 'x' : ' ') + text.slice(info.checkPos + 1);
};

const toggleTask = (view, lineFrom) => {
  if (view.state.readOnly) return;
  const { doc } = view.state;
  const line = doc.lineAt(lineFrom);
  const info = taskLineInfo(line.text);
  if (!info) return;
  const width = info.indent.length;
  const checking = !info.checked;

  // The row and everything nested under it: ticking a parent finishes its sub-items too, so the
  // block reads as one finished unit instead of a done line above still-undone children.
  const end = subtreeEnd(doc, line.number, width);
  const block = [];
  for (let n = line.number; n <= end; n++) {
    const text = doc.line(n).text;
    block.push(n === line.number || indentWidth(text) > width ? flipMark(text, checking) : text);
  }
  const text = block.join('\n');

  // Ticking sinks the whole block (children included) to the end of its list. Both halves are one
  // change set, so one Mod-z restores the order AND every mark at once.
  const tail = checking ? listTail(doc, line, width) : null;

  // Measured before the dispatch: the rows still show where they were, and their heights are what
  // the move shifts them by.
  const count = end - line.number + 1;
  const blockHeight = tail ? rowsPixelHeight(view, line.number, end) : 0;
  const betweenHeight = tail ? rowsPixelHeight(view, end + 1, tail) : 0;

  view.dispatch({
    changes: tail
      ? {
        from: line.from,
        to: doc.line(tail).to,
        // Everything after the block up to the last sibling, then the moved block itself.
        insert: `${doc.slice(doc.line(end + 1).from, doc.line(tail).to)}\n${text}`,
      }
      : { from: line.from, to: doc.line(end).to, insert: text },
    // One checkbox, one undo step: Mod-z after clicking a box unchecks it
    annotations: isolateHistory.of('full'),
    userEvent: 'input.checkbox',
  });

  // Same motion as dragging a row: the block travels down, the rows it passed rise.
  if (tail) {
    animateSink(view, {
      start: line.number,
      count,
      tail,
      blockHeight,
      betweenHeight,
    });
  }
};

// Views where the user actually placed a cursor; without one, "add a checkbox" goes to the bottom
const cursorPlaced = new WeakSet();

const taskCursorTracking = EditorView.domEventHandlers({
  pointerdown: (event, view) => {
    cursorPlaced.add(view);
    return false;
  },
  keydown: (event, view) => {
    cursorPlaced.add(view);
    return false;
  },
});

/**
 * Insert a new checkbox where the user last put the cursor (or at the bottom of the note).
 * Text goes in as a block: after the current line, or on the blank line the cursor is on.
 */
export const insertTask = (view) => {
  if (view.state.readOnly) return false;
  const { doc } = view.state;
  const hasCursor = cursorPlaced.has(view);
  const pos = hasCursor ? Math.min(view.state.selection.main.head, doc.length) : doc.length;

  let change;
  let prefix = TASK_PREFIX;
  if (!doc.length) {
    change = { from: 0, insert: prefix };
  } else {
    const line = doc.lineAt(pos);
    if (isCodeLine(view.state, line.from)) {
      // A code line is not a task: put the new task after the whole code block.
      const end = codeBlockEnd(view.state, line.from);
      if (end === null) return false;
      const nextStart = end < doc.length ? Math.min(end + 1, doc.length) : null;
      const next = nextStart === null ? null : doc.lineAt(nextStart);
      const needsBlankAfter = Boolean(next && next.text.trim() && !BLOCK_START_RE.test(next.text));
      change = { from: end, insert: `\n${prefix}${needsBlankAfter ? '\n' : ''}` };
    } else if (!line.text.trim()) {
      // A blank line already is a block gap: use it as the task's line. Keep any indentation it
      // has, and put the separating blank back when prose follows (the line we are replacing was
      // the only one between them).
      const next = line.number < doc.lines ? doc.line(line.number + 1) : null;
      const needsBlankAfter = Boolean(next && next.text.trim() && !BLOCK_START_RE.test(next.text));
      const indent = /^[ \t]*/.exec(line.text)[0];
      prefix = `${indent}${TASK_PREFIX}`;
      change = { from: line.from, to: line.to, insert: `${prefix}${needsBlankAfter ? '\n' : ''}` };
    } else if (taskLineInfo(line.text) || isListLine(line.text)) {
      // A task/list item: the new one is its sibling, at the same indent and with the same marker.
      // Insert after the whole list item, so nested lists and continuation lines stay with it.
      prefix = taskPrefixFor(line.text);
      const end = listItemEnd(view.state, line.from);
      change = { from: end ?? line.to, insert: `\n${prefix}` };
    } else {
      // Prose: a bullet list can interrupt a paragraph, so no blank is needed above the task.
      // One is still needed after it when another prose line follows.
      const next = line.number < doc.lines ? doc.line(line.number + 1) : null;
      const needsBlankAfter = Boolean(next && next.text.trim() && !BLOCK_START_RE.test(next.text));
      change = { from: line.to, insert: `\n${prefix}${needsBlankAfter ? '\n' : ''}` };
    }
  }

  const prefixOffset = change.insert.indexOf(prefix);
  view.dispatch({
    changes: change,
    selection: { anchor: change.from + prefixOffset + prefix.length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  });
  return true;
};

// ─── Keyboard while writing a task ───────────────────────────────────────────

// Enter at the end of a task continues the list; on an empty task it ends the list
const continueTask = (view) => {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  if (!selection.empty) return false;

  const line = view.state.doc.lineAt(selection.head);
  const info = taskLineInfo(line.text);
  if (!info || isCodeLine(view.state, line.from)) return false;
  if (selection.head !== line.to) {
    const block = getTaskBlock(view.state, line.from);
    const next = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1) : null;
    const hasChild = Boolean(next && next.text.trim()
      && lineIndent(view.state.doc, next.from) > lineIndent(view.state.doc, line.from));
    if (!block || block.endLine !== line.number || hasChild) return false;
    if (selection.head <= line.from + info.prefixEnd) return false;

    const insert = `\n${info.indent}${info.bullet} [ ] `;
    view.dispatch({
      changes: { from: selection.head, insert },
      selection: { anchor: selection.head + insert.length },
      userEvent: 'input',
      scrollIntoView: true,
    });
    return true;
  }

  const text = line.text.slice(info.prefixEnd);
  if (!text.trim()) {
    const doc = view.state.doc;
    let nextNumber = line.number + 1;
    while (nextNumber <= doc.lines && doc.line(nextNumber).text.trim() === '') nextNumber++;
    if (nextNumber <= doc.lines) {
      // The list continues below: remove the empty task and put the caret on the next content,
      // with the now-empty line left as the separator.
      view.dispatch({
        changes: { from: line.from, to: line.to },
        selection: { anchor: doc.line(nextNumber).from },
        annotations: isolateHistory.of('full'),
        userEvent: 'delete',
      });
    } else {
      // Leave the list: one blank line remains between the last task and the new line.
      view.dispatch({
        changes: { from: line.from, to: doc.length, insert: '\n' },
        selection: { anchor: line.from + 1 },
        annotations: isolateHistory.of('full'),
        userEvent: 'delete',
      });
    }
    return true;
  }

  const insert = `\n${info.indent}${info.bullet} [ ] `;
  view.dispatch({
    changes: { from: selection.head, insert },
    selection: { anchor: selection.head + insert.length },
    userEvent: 'input',
    scrollIntoView: true,
  });
  return true;
};

// Backspace right after the (hidden) marker removes the whole checkbox, turning the line into prose
const removeTaskPrefix = (view) => {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  if (!selection.empty) return false;

  const line = view.state.doc.lineAt(selection.head);
  const info = taskLineInfo(line.text);
  if (!info || isCodeLine(view.state, line.from)) return false;
  const prefixFrom = line.from + info.indent.length;
  const prefixTo = line.from + info.prefixEnd;
  if (selection.head !== prefixTo) return false;

  view.dispatch({
    changes: { from: prefixFrom, to: prefixTo },
    selection: { anchor: prefixFrom },
    annotations: isolateHistory.of('full'),
    userEvent: 'delete',
  });
  return true;
};

// Above the markdown language's own Enter/Backspace keymap (which also uses Prec.high): inside a
// task we decide, otherwise the event falls through to it
const taskKeymap = Prec.highest(keymap.of([
  { key: 'Enter', run: continueTask },
  { key: 'Backspace', run: removeTaskPrefix },
]));

// The marker is hidden behind the widget: keep the caret out of it, or typing there would edit
// invisible characters (`- [ ]` → `x- [ ]`). Move empty selections to just after the checkbox.
const taskSelectionFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged) return tr;
  if (tr.selection.ranges.length !== 1 || !tr.selection.main.empty) return tr;

  const line = tr.state.doc.lineAt(tr.selection.main.head);
  const info = taskLineInfo(line.text);
  if (!info || isCodeLine(tr.state, line.from)) return tr;

  const prefixTo = line.from + info.prefixEnd;
  if (tr.selection.main.head >= line.from && tr.selection.main.head < prefixTo) {
    return [tr, { selection: { anchor: prefixTo } }];
  }
  return tr;
});

// The replacement behaves as one unit for arrow keys / Home / End
const taskAtomicRanges = EditorView.atomicRanges.of(
  (view) => view.plugin(taskListPlugin)?.decorations || Decoration.none,
);

// ─── Styling ─────────────────────────────────────────────────────────────────

// The tick inside a checked box. Drawn as an inline SVG rather than a rotated L: a rotated border
// box rotates about its own centre, but its ink (an L) is not centred on that point — the check
// ended up ~4px low and looked like a slash. An SVG is centred by geometry, scales with the box
// and keeps the arms at the right proportion (14 × 10.6 in a 24 box).
const TASK_TICK_URL =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23ffffff' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12.5l4.6 4.6L19 6.5'/%3E%3C/svg%3E\")";

const taskTheme = EditorView.theme({
  '.cm-task-widget': {
    display: 'inline-flex',
    alignItems: 'center',
    // 3px, not 5: the handle used to hang 2px out of the scroller on a negative margin and its left
    // dot column was clipped by `overflow: hidden`. Moving that 2px into the gap keeps grip + gap at
    // exactly 13px, so the checkbox and the words stay where they were while the handle sits fully
    // inside the content box.
    gap: '3px',
    marginRight: '6px',
    verticalAlign: 'middle',
    // `middle` centres the box on the x-height, which puts a quarter of it below the baseline
    // (it sits 3.6px low against Lora's 11px caps). Relative top lifts it onto the cap's centre:
    // 2px above the caps, 2px below the baseline. Painting only — no effect on the line box.
    position: 'relative',
    top: '-1.5px',
    lineHeight: '1',
    userSelect: 'none',
    whiteSpace: 'nowrap',
  },
  '.cm-task-grip': {
    width: '10px',
    height: '15px',
    flex: '0 0 auto',
    // No negative margin: the scroller is `overflow: hidden` and starts at the content edge, so
    // anything hanging left of it gets cut. The 2px it used to steal lives in the widget gap instead.
    marginLeft: '0',
    borderRadius: '3px',
    cursor: 'grab',
    touchAction: 'none',
    opacity: '0.4',
    position: 'relative',
    // 2 × 3 dots, in the platform coral rather than the stone grey
    backgroundImage: 'radial-gradient(circle at 2.5px 2.5px, #e85d56 1.35px, transparent 1.45px)',
    backgroundSize: '5px 5px',
    transition: 'opacity 120ms ease',
  },
  // Bigger hit area than the dots suggest, so a finger or a hurried mouse still grabs the row.
  // Kept clear of the checkbox: 4px reaches into the 5px gap without sitting on top of it.
  // Vertical inset stays inside the line box: a taller hit area makes CodeMirror's scroller
  // 4px taller than the line and shifts the text when the caret is revealed.
  '.cm-task-grip::before': {
    content: '""',
    position: 'absolute',
    inset: '-3px -4px',
  },
  '.cm-line:hover .cm-task-grip': { opacity: '0.7' },
  // `&` is the editor element itself, which is where the plugin puts these classes
  '&.cm-task-dragging .cm-task-grip': { cursor: 'grabbing', opacity: '0.7' },
  '.cm-task-check': {
    boxSizing: 'border-box',
    width: '19px',
    height: '19px',
    flex: '0 0 auto',
    margin: '0',
    padding: '0',
    position: 'relative',
    border: '1.6px solid #bfb2a1',
    // Round. 19px is the largest size that still fits the 21.7px line box without pushing the
    // rows apart (20px starts growing it); the widget stays centred on the cap height, so the
    // box grows evenly above and below instead of sinking.
    borderRadius: '50%',
    background: 'transparent',
    cursor: 'pointer',
    transition: 'background-color 120ms ease, border-color 120ms ease',
  },
  '.cm-task-check:hover': { borderColor: '#e85d56' },
  // Checked used to fill with the full accent (#e85d56). A solid disc of the most saturated colour
  // on the page is ~3× the ink of the unchecked hairline, so finished rows outshouted the rows still
  // to do — backwards. Same hue at ~50% strength (#eda39c) keeps the box unmistakably ticked while
  // sitting quieter than the text beside it; the white tick stays heavy (2.8) because contrast on a
  // softer fill is lower, and the strike already carries the "done" reading.
  '.cm-task-check.is-checked': {
    backgroundColor: '#eda39c',
    borderColor: '#eda39c',
    backgroundImage: TASK_TICK_URL,
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'center',
    backgroundSize: '86%',
  },
  // A finished line has to read as finished at a glance: the old #9c9892 with a 65% strike was
  // barely a shade off the cream, so it looked like a rendering artefact rather than a cross-out.
  // Now that the checked box is the softer #eda39c, the text steps back with it: #78716c (the 4.5:1
  // stone-500) still sat at body weight, so the line reads as "done" rather than "still reading".
  // #8a847b lands ~3.3:1 on the cream — deliberately under the body-text bar, since the strike is
  // the primary signal and this is de-emphasised text, not content you have to read.
  '.cm-line.cm-task-done': {
    // `.cm-line` (0,2,0 once the theme prefixes it) was beating a bare `.cm-task-done` (0,1,0), so
    // the grey never actually applied — only the faint strike did. Two classes on the line fixes it.
    color: '#8a847b',
  },
  // Struck from the first character of text after the checkbox to the end of the line. On the line
  // itself the decoration also runs through the leading indent, which painted a stray dash to the
  // left of the grip on every checked child row.
  '.cm-task-done-text': {
    textDecoration: 'line-through',
    textDecorationColor: 'rgba(138, 132, 123, 0.85)',
    textDecorationThickness: '1px',
  },
  '.cm-task-drag-source': { opacity: '0.35' },
  // 'row' drag: the lifted copy is the only visible copy, so the document's rows become the hole.
  // opacity (not visibility) keeps the row in the accessibility tree and still measures normally.
  '&.cm-task-lifting .cm-task-drag-source': { opacity: '0' },
  '&.cm-task-lifting .cm-task-grip': { opacity: '0.75' },
});

// ─── Extension ───────────────────────────────────────────────────────────────

// `taskDragMode` is provided by whichever Compartment holds it (or defaults to 'row' when absent)
export const markdownTaskList = [
  taskListPlugin,
  taskDragField,
  taskAtomicRanges,
  taskSelectionFilter,
  taskKeymap,
  taskCursorTracking,
  taskTheme,
];
