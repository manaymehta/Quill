import React, { forwardRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUIStore } from '../../store/useUIStore';
import { MdOutlineStickyNote2, MdOutlineDelete, MdOutlineAutoGraph, MdOutlineArchive, MdAdd, MdOutlineFolder } from 'react-icons/md';
import { useFoldersStore } from '../../store/useFoldersStore';
import { useSearchStore } from '../../store/useSearchStore';
import { useTabsStore } from '../../store/useTabsStore';
import { useFoldersQuery } from '../../hooks/useNotesQuery';
import { useCreateFolderMutation } from '../../hooks/useFolderMutations';
import FolderTree from './FolderTree';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { MOBILE_QUERY, RAIL_ROOM_QUERY } from '../../constants/breakpoints';

const Sidebar = forwardRef((props, ref) => {
  const navigate = useNavigate();
  const isSidebarOpen = useUIStore((s) => s.isSidebarOpen);
  const isEditorFullscreen = useUIStore((s) => s.isEditorFullscreen);
  const isEditorActive = useTabsStore((s) => s.activeTabId !== 'home');
  // Full-screen editor: no icon rail on wide screens either; the sidebar only slides in from the
  // editor's menu button, as on phones. The floating editor does the same on a window too narrow to
  // hold its card beside the rail: the rail would cover the card's left edge, so it steps aside and
  // the editor takes the strip back (see RAIL_ROOM_QUERY).
  const isRailRoomLacking = useMediaQuery(RAIL_ROOM_QUERY);
  const hideRail = isEditorActive && (isEditorFullscreen || isRailRoomLacking);
  const location = useLocation();

  const { data: folders = [] } = useFoldersQuery();
  const createFolderMutation = useCreateFolderMutation();

  const [isFoldersCollapsed, setIsFoldersCollapsed] = useState(false);
  const isFoldersOpen = isSidebarOpen && !isFoldersCollapsed;
  // The dropdown has two different closes: its own (Folders row) can fold the list visibly, but
  // when the whole sidebar is closing it must get out of the way quickly so the list is not
  // squashed sideways and downwards at the same time.
  const dropdownTiming = isFoldersOpen
    ? { grid: '260ms cubic-bezier(0.22, 1, 0.36, 1)', content: '220ms cubic-bezier(0.22, 1, 0.36, 1)' }
    : isSidebarOpen
      ? { grid: '200ms cubic-bezier(0.4, 0, 0.2, 1)', content: '200ms cubic-bezier(0.4, 0, 0.2, 1)' }
      : { grid: '120ms cubic-bezier(0.4, 0, 0.2, 1)', content: '100ms cubic-bezier(0.4, 0, 0.2, 1)' };
  const [showAddFolderInput, setShowAddFolderInput] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [expandedFolders, setExpandedFolders] = useState({});

  const toggleExpand = (id) => {
    setExpandedFolders(prev => ({ ...prev, [id]: !prev[id] }));
  };


  let activeFolderId = null;
  const match = location.pathname.match(/^\/folder\/([^/]+)/);
  if (match) {
    activeFolderId = match[1];
  }

  const isFoldersActive = activeFolderId !== null || location.search === '?view=folders';

  const menuItems = [
    { icon: <MdOutlineStickyNote2 size={24} />, text: 'All Notes', path: '/dashboard' },
    { icon: <MdOutlineArchive size={24} />, text: 'Archive', path: '/archive' },
    { icon: <MdOutlineAutoGraph size={24} />, text: 'Graph', path: '/graph' },
    { icon: <MdOutlineDelete size={24} />, text: 'Trash', path: '/trash' },
  ];

  return (
    <div
      ref={ref}
      className={`
        fixed top-0 left-0 h-full h-dvh bg-(--page-bg) 
        transform transition-all z-[80]
        overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-thin
        ${isSidebarOpen
          ? 'translate-x-0 w-55 duration-[250ms] ease-[cubic-bezier(0.16,1,0.3,1)]'
          : `-translate-x-full w-55 duration-200 ease-[cubic-bezier(0.2,0,0,1)] ${hideRail ? 'sm:w-16' : 'sm:translate-x-0 sm:w-16'}`}
      `}
    >
      <div className="py-4">
        <h2 className="text-xl font-semibold"><br></br></h2>
      </div>
      <ul className="px-1 space-y-1 mt-3 text-[#e85d56] text-xl font-medium">
        {menuItems.map((item, index) => (
          <li key={index}>
            <button
              className={`cursor-pointer w-full flex items-center h-14 rounded-4xl transition-colors duration-200 ease-in-out hover:duration-0 overflow-hidden text-left ${
                (item.path === '/dashboard'
                  ? location.pathname === '/dashboard' && !location.search.includes('view=folders')
                  : location.pathname === item.path)
                ? 'bg-[#4c2f2e]'
                : 'hover:bg-[#313337]'
              }`}
              onClick={() => {
                useFoldersStore.getState().setActiveFolderId(null);
                const isActive = item.path === '/dashboard'
                  ? location.pathname === '/dashboard' && !location.search.includes('view=folders')
                  : location.pathname === item.path;
                
                if (isActive) {
                  useTabsStore.getState().setActiveTab('home');
                  // The agent chat shows on this same page; with no navigation it stayed open (leaving
                  // the chat is otherwise tied to the URL changing, see MainLayout)
                  if (useSearchStore.getState().searchMode === 'agent') useSearchStore.getState().setSearchMode('keyword');
                } else {
                  navigate(item.path);
                }
                if (window.matchMedia(MOBILE_QUERY).matches && isSidebarOpen) {
                  useUIStore.getState().toggleSidebar();
                }
              }}
            >
              <div className="w-14 flex-shrink-0 flex items-center justify-center">
                {item.icon}
              </div>
              <div className={`overflow-hidden text-left flex-1 min-w-0 transition-opacity ${isSidebarOpen ? 'opacity-100 duration-[250ms] ease-[cubic-bezier(0.16,1,0.3,1)]' : 'opacity-100 sm:opacity-0 duration-200 ease-[cubic-bezier(0.2,0,0,1)]'}`}>
                <span className="whitespace-nowrap text-left block">
                  {item.text}
                </span>
              </div>
            </button>
          </li>
        ))}

        {/* Collapsible Folders menu item */}
        <li>
          <div className="flex flex-col">
            <div
              className={`cursor-pointer w-full flex items-center h-14 rounded-4xl transition-colors duration-200 ease-in-out hover:duration-0 overflow-hidden text-left ${isFoldersActive ? 'bg-[#4c2f2e]' : 'hover:bg-[#313337]'}`}
              onClick={() => {
                const targetPath = '/dashboard?view=folders';
                if (location.pathname === '/dashboard' && location.search.includes('view=folders')) {
                  useTabsStore.getState().setActiveTab('home');
                } else {
                  navigate(targetPath);
                }
                if (window.matchMedia(MOBILE_QUERY).matches && isSidebarOpen) {
                  useUIStore.getState().toggleSidebar();
                } else {
                  if (!isSidebarOpen) {
                    useUIStore.getState().toggleSidebar();
                    setIsFoldersCollapsed(false);
                  } else {
                    setIsFoldersCollapsed(prev => !prev);
                  }
                }
              }}
            >
              <div className="w-14 flex-shrink-0 flex items-center justify-center">
                <MdOutlineFolder size={24} />
              </div>
              <div className={`overflow-hidden flex items-center justify-between text-left flex-1 min-w-0 pr-4 transition-opacity ${isSidebarOpen ? 'opacity-100 duration-[250ms] ease-[cubic-bezier(0.16,1,0.3,1)]' : 'opacity-100 sm:opacity-0 duration-200 ease-[cubic-bezier(0.2,0,0,1)]'}`}>
                <span className="whitespace-nowrap text-left">Folders</span>
                <div className="flex items-center gap-1">
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowAddFolderInput(true);
                      if (isFoldersCollapsed) setIsFoldersCollapsed(false);
                    }}
                    className="p-1 hover:text-white hover:bg-black/20 rounded transition-colors cursor-pointer text-stone-400"
                    title="Add Folder"
                  >
                    <MdAdd size={18} />
                  </div>
                </div>
              </div>
            </div>

            {/* The dropdown stays mounted and is clipped by a 0fr→1fr grid row: the height follows
                the actual content (including nested folders opening/closing), instead of a measured
                "auto" height that would clip them. Same open/close curves as the sidebar. */}
            <div
              className="grid ml-5"
              style={{
                gridTemplateRows: isFoldersOpen ? '1fr' : '0fr',
                transition: `grid-template-rows ${dropdownTiming.grid}`,
              }}
              aria-hidden={!isFoldersOpen}
            >
              <div className="overflow-hidden min-h-0">
                <div
                  className={`pl-1 pr-1 py-1 border-l-2 ${folders.some(f => f.parentId === null && !f.isDeleted && f._id === activeFolderId) ? 'border-[#414549]' : 'border-[#2d3033]'}`}
                  style={{
                    opacity: isFoldersOpen ? 1 : 0,
                    transform: isFoldersOpen ? 'translateY(0)' : 'translateY(-4px)',
                    transition: `opacity ${dropdownTiming.content}, transform ${dropdownTiming.content}`,
                  }}
                >
                  {isFoldersOpen && showAddFolderInput && (
                    <div className="flex items-center h-10 px-2 rounded-lg bg-[#282a2d] mb-1">
                      <MdOutlineFolder size={20} style={{ color: '#f4eadc' }} className="mr-2 flex-shrink-0" />
                      <input
                        autoFocus
                        type="text"
                        placeholder="Folder name..."
                        value={newFolderName}
                        onChange={(e) => setNewFolderName(e.target.value)}
                        onBlur={() => {
                          setShowAddFolderInput(false);
                          setNewFolderName('');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            if (newFolderName.trim()) {
                              createFolderMutation.mutate({ name: newFolderName.trim() });
                            }
                            setShowAddFolderInput(false);
                            setNewFolderName('');
                          } else if (e.key === 'Escape') {
                            setShowAddFolderInput(false);
                            setNewFolderName('');
                          }
                        }}
                        className="bg-transparent text-white text-sm outline-none w-full"
                      />
                    </div>
                  )}

                  <FolderTree
                    parentId={null}
                    depth={0}
                    expandedFolders={expandedFolders}
                    onToggleExpand={toggleExpand}
                    activeFolderId={activeFolderId}
                  />
                </div>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>
  );
});

export default Sidebar;
