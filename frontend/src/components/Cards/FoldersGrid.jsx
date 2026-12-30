import React, { useState, useMemo } from 'react';
import { DndContext, closestCenter, MouseSensor, TouchSensor, useSensor, useSensors, DragOverlay } from '@dnd-kit/core';
import { arrayMove, SortableContext, rectSortingStrategy } from '@dnd-kit/sortable';
import { MdFolder, MdAdd } from 'react-icons/md';
import FolderCard from './FolderCard';
import { useCreateFolderMutation, useReorderFoldersMutation } from '../../hooks/useFolderMutations';
import { useFoldersQuery, useFolderNoteCountsQuery } from '../../hooks/useNotesQuery';

const FoldersGrid = ({
    folders,
    parentId = null,
    onRename,
    onColorChange,
    onDelete,
    isAddingFolder,
    setIsAddingFolder,
    isTrash = false,
    onRestore,
    onDeletePermanent
}) => {
    const createFolderMutation = useCreateFolderMutation();
    const reorderFoldersMutation = useReorderFoldersMutation();
    const [newFolderNameInline, setNewFolderNameInline] = useState('');
    const [activeId, setActiveId] = useState(null);

    const { data: allFolders = [] } = useFoldersQuery({ enabled: !isTrash });
    const { data: noteCountsById = {} } = useFolderNoteCountsQuery({ enabled: !isTrash });

    // Notes and subfolders filed directly in each folder. Trashed folders carry their own counts
    // (what went to Trash with them); live ones count subfolders from the folder list and notes
    // from the server's per-folder counts.
    const counts = useMemo(() => {
        const subfolderCounts = new Map();
        const noteCounts = new Map();
        if (isTrash) {
            for (const f of folders || []) {
                subfolderCounts.set(String(f._id), f.subfolderCount || 0);
                noteCounts.set(String(f._id), f.noteCount || 0);
            }
            return { subfolderCounts, noteCounts };
        }
        for (const f of allFolders) {
            if (f.parentId && !f.isDeleted) {
                const pid = String(f.parentId);
                subfolderCounts.set(pid, (subfolderCounts.get(pid) || 0) + 1);
            }
        }
        for (const [fid, count] of Object.entries(noteCountsById)) noteCounts.set(fid, count);
        return { subfolderCounts, noteCounts };
    }, [allFolders, noteCountsById, folders, isTrash]);

    const sortableItems = useMemo(() => (folders || []).map(f => f._id), [folders]);

    const sensors = useSensors(
        useSensor(MouseSensor, {
            activationConstraint: {
                distance: 3,
            },
        }),
        useSensor(TouchSensor, {
            activationConstraint: {
                delay: 500,
                tolerance: 5,
            },
        })
    );

    const handleCreateFolderInline = () => {
        if (newFolderNameInline.trim()) {
            createFolderMutation.mutate({ name: newFolderNameInline.trim(), parentId });
        }
        setIsAddingFolder(false);
        setNewFolderNameInline('');
    };

    const handleDragStart = (event) => {
        setActiveId(event.active.id);
    };

    const handleDragEnd = (event) => {
        setActiveId(null);
        const { active, over } = event;
        if (!over) return;

        if (active.id !== over.id) {
            const oldIndex = folders.findIndex((f) => f._id === active.id);
            const newIndex = folders.findIndex((f) => f._id === over.id);

            const newFolders = arrayMove(folders, oldIndex, newIndex);
            // Temporary IDs aren't valid MongoDB ObjectIds yet; skip them from server reorder updates.
            if (newFolders.some((f) => f.isPending)) return;
            const updates = newFolders.map((f, idx) => ({
                _id: f._id,
                orderIndex: idx
            }));
            reorderFoldersMutation.mutate({ parentId, updates });
        }
    };

    const handleDragCancel = () => {
        setActiveId(null);
    };

    const activeFolder = activeId ? folders.find((f) => f._id === activeId) : null;

    // Inner grid content
    const gridContent = (
        <div className={`grid grid-cols-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 md:gap-4 ${activeId ? 'is-dragging-active' : ''}`}>
            {folders.map(folder => {
                const fid = String(folder._id);
                return (
                    <FolderCard
                        key={folder._id}
                        folder={folder}
                        subfoldersCount={counts.subfolderCounts.get(fid) || 0}
                        notesCount={counts.noteCounts.get(fid) || 0}
                        onRename={onRename}
                        onColorChange={onColorChange}
                        onDelete={onDelete}
                        isTrash={isTrash}
                        onRestore={onRestore}
                        onDeletePermanent={onDeletePermanent}
                    />
                );
            })}

            {/* Inline Adding Card (Not sortable/draggable, kept at the end) */}
            {isAddingFolder && (
                <div key="inline-add-folder-wrapper" className="folder-card-wrapper">
                    <div 
                        className="group relative physical-folder-card select-none flex flex-col justify-between z-10 animate-card-fade-in"
                    >
                        <div 
                            className="p-2 sm:p-3 rounded-xl inline-flex items-center justify-center shadow-sm self-start"
                            style={{ backgroundColor: '#e85d5620', color: '#e85d56' }}
                        >
                            <MdFolder className="text-[16cqi] sm:text-2xl" />
                        </div>
                        <div className="mt-auto relative z-10 no-card-click">
                            <input
                                autoFocus
                                type="text"
                                placeholder="Folder name..."
                                value={newFolderNameInline}
                                onChange={(e) => setNewFolderNameInline(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleCreateFolderInline();
                                    if (e.key === 'Escape') {
                                        setIsAddingFolder(false);
                                        setNewFolderNameInline('');
                                    }
                                }}
                                onBlur={handleCreateFolderInline}
                                className="bg-[#2a2b2e] text-white text-[11cqi] sm:text-md outline-none border border-[#e85d56] px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl w-full font-medium shadow-inner"
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* New Folder Placeholder Card (Not sortable/draggable, kept at the end) */}
            {!isAddingFolder && !isTrash && (
                <div key="new-folder-placeholder-wrapper" className="folder-card-wrapper">
                    <div 
                        onClick={() => setIsAddingFolder(true)}
                        className="group relative cursor-pointer transition-transform duration-300 select-none flex flex-col items-center justify-center hover:-translate-y-1"
                        style={{
                            marginTop: 'clamp(0.6rem, 10cqi, 1.25rem)',
                            height: 'clamp(105px, 70cqi, 150px)',
                        }}
                    >
                        <svg
                            className="absolute w-full pointer-events-none"
                            style={{
                                height: 'calc(100% + clamp(0.6rem, 10cqi, 1.25rem))',
                                top: 'calc(-1 * clamp(0.6rem, 10cqi, 1.25rem))',
                                left: 0,
                                overflow: 'visible'
                            }}
                            viewBox="0 0 320 174"
                            preserveAspectRatio="none"
                            xmlns="http://www.w3.org/2000/svg"
                        >
                            <path
                                className="transition-colors duration-300 group-hover:stroke-[#5a5f63]"
                                d="M 0,158 L 0,16 A 16,16 0 0 1 16,0 L 136,0 C 152,0 160,24 176,24 L 304,24 A 16,16 0 0 1 320,40 L 320,158 A 16,16 0 0 1 304,174 L 16,174 A 16,16 0 0 1 0,158 Z"
                                fill="none"
                                stroke="#3c4043"
                                strokeWidth="2"
                                strokeDasharray="6 4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                vectorEffect="non-scaling-stroke"
                            />
                        </svg>
                        <div className="relative z-10 p-[6cqi] sm:p-4 rounded-full bg-[#3c4043]/30 text-gray-400 group-hover:text-[#e85d56] group-hover:bg-[#e85d56]/10 transition-colors duration-300">
                            <MdAdd className="text-[18cqi] sm:text-3xl" />
                        </div>
                        <span className="relative z-10 mt-1.5 sm:mt-3 text-[10cqi] sm:text-sm font-medium text-gray-500 group-hover:text-gray-300 transition-colors">New Folder</span>
                    </div>
                </div>
            )}
        </div>
    );

    // If it's trash, render static layout without drag context.
    if (isTrash) {
        return gridContent;
    }

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
        >
            <SortableContext items={sortableItems} strategy={rectSortingStrategy}>
                {gridContent}
            </SortableContext>

            <DragOverlay>
                {activeFolder ? (
                    <FolderCard
                        folder={activeFolder}
                        subfoldersCount={counts.subfolderCounts.get(String(activeFolder._id)) || 0}
                        notesCount={counts.noteCounts.get(String(activeFolder._id)) || 0}
                        isOverlay={true}
                    />
                ) : null}
            </DragOverlay>
        </DndContext>
    );
};

export default FoldersGrid;
