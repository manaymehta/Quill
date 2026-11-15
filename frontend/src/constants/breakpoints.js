// Layout breakpoints as media queries, matching Tailwind's defaults (sm = 40rem, md = 48rem) so
// JS decisions agree with the sm:/md: classes. Use with useMediaQuery() while rendering, or
// window.matchMedia(query).matches at the moment of an action.
export const MOBILE_QUERY = '(max-width: 639px)';      // below sm: phones
export const BELOW_TABLET_QUERY = '(max-width: 767px)'; // below md: phones + small tablets
// The summary panel stays beside the editor down to 900px (card ~572px, compact action bar); below
// that it becomes the shared bottom sheet. Latched when the panel opens — see GlobalEditorOverlay.
export const PANEL_NARROW_QUERY = '(max-width: 56.24rem)';
// From here the sidebar pushes the page aside; below it, it floats over the page instead, because
// the 220px it takes would leave the notes grid too little room for a card (see NotesGrid).
export const SIDEBAR_DOCK_QUERY = '(min-width: 56.25rem)';
// The floating editor is 790px wide and centred on the page, and the closed sidebar is a 64px rail
// over the page's left strip. Below this window the card's left edge would slide under the rail, so
// the rail steps aside instead and the editor keeps its full width — the same way it already takes
// the window in full screen. 790 + 2 x 64 + the 8px scrollbar strip = 926; the strip is the Windows
// one, so on a platform that overlays its scrollbar the rail goes 8px early, which is invisible.
export const RAIL_ROOM_QUERY = '(max-width: 57.8125rem)';
// Below this, the open (220px) sidebar reaches the floating editor's card: the card's left edge is at
// (page - 790) / 2, so it is under the sidebar while the page is narrower than 790 + 2 x 220 = 1230
// (1238 on a window with the 8px scrollbar strip). The page itself moves aside for the sidebar, but
// the editor's layer is fixed, so there the sidebar is an overlay and is dimmed as one.
export const SIDEBAR_COVERS_EDITOR_QUERY = '(max-width: 77.3125rem)';
