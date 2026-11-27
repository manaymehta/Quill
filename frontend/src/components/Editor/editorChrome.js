// The editor card's chrome (rounded corners, border, shadow), shared by the editor and its loading
// placeholder. The card keeps the same chrome in card and full-screen modes: full screen is the same
// floating card enlarged, with the page gap still around it. GlobalEditorOverlay sets
// --editor-radius and --editor-chrome on the layer around the card.
export const EDITOR_RADIUS_PX = 24;

// The editor's bottom toolbar height, keyed by the editor's own breakpoint
// (BELOW_TABLET_QUERY, which differs from the dock's phone breakpoint).
export const EDITOR_TOOLBAR_H_PX = { phone: 46, desktop: 52 };

// One scale for the toolbar's contents, so its parts cannot drift apart (they had: 32 / 34 / 36px
// buttons in the same row, and an icon that shrank by a third while its neighbours shrank by a
// fifth). A control is as tall as the bar less this inset on each side, so both bar sizes are
// equally snug; the label steps up with the taller bar, and the count stays one step below it.
export const EDITOR_TOOLBAR_INSET_PX = 7;
export const EDITOR_TOOLBAR_LABEL_CLASS = 'text-xs md:text-[13px]';
export const EDITOR_TOOLBAR_COUNT_CLASS = 'text-[11px] md:text-xs';

// The card's own width at which the labels stop fitting — the same number the old container query
// used, now the only place it is decided (the labels are set from JavaScript), so the bar cannot
// hold two opinions about its own width. Below it the bar is icons only, and an icon standing alone
// is drawn larger than one read beside its label.
export const EDITOR_TOOLBAR_COMPACT_PX = 660;
export const EDITOR_TOOLBAR_ICON_PX = { solo: 20, labelled: 16 };

export const EDITOR_CARD_STYLE = {
  border: 'none',
  borderRadius: `var(--editor-radius, ${EDITOR_RADIUS_PX}px)`,
  // Tailwind's shadow-sm, faded with the chrome
  boxShadow: '0 1px 3px 0 rgb(0 0 0 / calc(0.1 * var(--editor-chrome, 1))), 0 1px 2px -1px rgb(0 0 0 / calc(0.1 * var(--editor-chrome, 1)))',
};
