import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import axiosInstance from '../utils/axiosInstance';
import { QUERY_KEYS } from './useNotesQuery';
import { useTabsStore } from '../store/useTabsStore';
import { useToastStore } from '../store/useToastStore';
import { useModalStore } from '../components/Modals/useModalStore';
import { editorRegistry } from '../utils/editorRegistry';
import { noteIndexingFailed } from '../utils/noteIndexing';
import { toggleTaskAt, toggleTaskAtLine } from '../utils/contentTasks';
import { TOAST, MODAL_MESSAGES } from '../constants/toastMessages';

const isCanceled = (err) => axios.isCancel(err) || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED';

const hasEmbeddingIssue = (data) => ["failed", "partial"].includes(data?.embedding?.status);

// A change shown at once: update(key, list) gives each cached notes list its new value (or the same
// list when untouched). The lists are written first and fetches still in flight are then cancelled
// without reverting (as the reorder does), so a fetch that started earlier can't land over the
// change. Returns the previous lists, to put back if the server refuses.
const patchNoteLists = (queryClient, update) => {
  const previous = queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES });
  for (const [key, list] of previous) {
    if (!Array.isArray(list)) continue;
    const next = update(key, list);
    if (next !== list) queryClient.setQueryData(key, next);
  }
  queryClient.cancelQueries({ queryKey: QUERY_KEYS.NOTES }, { revert: false });
  return { previous };
};

const restoreNoteLists = (queryClient, context) => {
  context?.previous?.forEach(([key, data]) => queryClient.setQueryData(key, data));
};

const without = (list, noteId) => (list.some((n) => n._id === noteId) ? list.filter((n) => n._id !== noteId) : list);
const noteIdOf = (variables) => (typeof variables === 'string' ? variables : variables?.noteId || variables?._id);
// Cached list keys: ['notes', 'home' | 'archived' | 'trash'], ['notes', 'folder', id], ['notes', 'graph', { includeArchived }]
const listName = (key) => key[1];

export const findCachedNote = (queryClient, noteId) => {
  for (const [, list] of queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES })) {
    const note = Array.isArray(list) && list.find((n) => n._id === noteId);
    if (note) return note;
  }
  return null;
};

const insertAt = (list, note, index) => {
  if (!note || list.some((n) => n._id === note._id)) return list;
  const targetIndex = typeof index === 'number' && index >= 0 && index <= list.length ? index : list.length;
  const next = [...list];
  next.splice(targetIndex, 0, note);
  return next;
};

const inFlightRequests = new Map();

export const useDeleteNoteMutation = () => {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (variables) => {
      const noteId = typeof variables === 'string' ? variables : variables?.noteId || variables?._id;
      if (noteId && useTabsStore.getState().isTabOpen(noteId)) {
        useToastStore.getState().showToast(TOAST.TAB_OPEN_WARNING);
        const err = new Error("NOTE_OPEN_IN_TAB");
        err.suppressToast = true;
        throw err;
      }
      const existing = inFlightRequests.get(noteId);
      if (existing) existing.abort();

      const controller = new AbortController();
      inFlightRequests.set(noteId, controller);
      try {
        const response = await axiosInstance.delete(`/delete-note/${noteId}`, { signal: controller.signal });
        return response.data;
      } finally {
        if (inFlightRequests.get(noteId) === controller) {
          inFlightRequests.delete(noteId);
        }
      }
    },
    // The card leaves every list and joins Trash at once
    onMutate: (variables) => {
      const noteId = noteIdOf(variables);
      if (!noteId || useTabsStore.getState().isTabOpen(noteId)) return {};

      const noteSnapshot = typeof variables === 'object' && variables !== null
        ? variables
        : findCachedNote(queryClient, noteId);
      const indices = new Map();
      for (const [key, list] of queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES })) {
        if (!Array.isArray(list)) continue;
        const idx = list.findIndex((n) => n._id === noteId);
        if (idx !== -1) indices.set(key, idx);
      }

      const trashedNote = noteSnapshot
        ? { ...noteSnapshot, isDeleted: true, deletedAt: new Date().toISOString() }
        : null;

      const context = patchNoteLists(queryClient, (key, list) => {
        const name = listName(key);
        if (name === 'trash') {
          return trashedNote && !list.some((n) => n._id === noteId) ? [trashedNote, ...list] : list;
        }
        return without(list, noteId);
      });

      useToastStore.getState().showToast({
        ...TOAST.NOTE_DELETED,
        onUndo: noteId
          ? () => {
              const active = inFlightRequests.get(noteId);
              if (active) {
                active.abort();
                inFlightRequests.delete(noteId);
              }

              patchNoteLists(queryClient, (key, list) => {
                const name = listName(key);
                if (name === 'trash') {
                  return without(list, noteId);
                }
                if (indices.has(key) && noteSnapshot) {
                  return insertAt(list, noteSnapshot, indices.get(key));
                }
                return list;
              });

              const reverseController = new AbortController();
              inFlightRequests.set(noteId, reverseController);
              axiosInstance.put(`/restore-note/${noteId}`, {}, { signal: reverseController.signal })
                .catch((err) => {
                  if (isCanceled(err)) return;
                  patchNoteLists(queryClient, (key, list) => {
                    const name = listName(key);
                    if (name === 'trash') {
                      return trashedNote && !list.some((n) => n._id === noteId) ? [trashedNote, ...list] : list;
                    }
                    return without(list, noteId);
                  });
                  useToastStore.getState().showToast(err.response?.data?.message || "Failed to restore note", "error");
                })
                .finally(() => {
                  if (inFlightRequests.get(noteId) === reverseController) {
                    inFlightRequests.delete(noteId);
                  }
                });
            }
          : null,
      });

      return context;
    },
    onSuccess: () => {},
    onError: (error, _variables, context) => {
      if (isCanceled(error)) return;
      restoreNoteLists(queryClient, context);
      if (error?.message === "NOTE_OPEN_IN_TAB" || error?.suppressToast) return;
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to delete note", "error");
    },
    onSettled: (_data, error) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
      if (error && !isCanceled(error) && error.message !== "NOTE_OPEN_IN_TAB" && !error.suppressToast) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });

  const promptDelete = (noteOrId) => {
    const noteId = typeof noteOrId === 'string' ? noteOrId : noteOrId?._id;
    if (!noteId) return false;

    if (useTabsStore.getState().isTabOpen(noteId)) {
      useToastStore.getState().showToast(TOAST.TAB_OPEN_WARNING);
      return false;
    }

    useModalStore.getState().openConfirmModal({
      ...MODAL_MESSAGES.DELETE_NOTE,
      onConfirm: () => mutation.mutate(noteOrId),
    });
    return true;
  };

  const mutateWithTabGuard = (noteOrId) => {
    const noteId = typeof noteOrId === 'string' ? noteOrId : noteOrId?._id;
    if (!noteId) return false;

    if (useTabsStore.getState().isTabOpen(noteId)) {
      useToastStore.getState().showToast(TOAST.TAB_OPEN_WARNING);
      return false;
    }

    mutation.mutate(noteOrId);
    return true;
  };

  return {
    ...mutation,
    promptDelete,
    mutateWithTabGuard,
  };
};

export const useArchiveNoteMutation = () => {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async ({ noteId, isArchived }) => {
      const existing = inFlightRequests.get(noteId);
      if (existing) existing.abort();

      const controller = new AbortController();
      inFlightRequests.set(noteId, controller);
      try {
        const response = await axiosInstance.put(`/update-note-archive/${noteId}`, { isArchived }, { signal: controller.signal });
        return response.data;
      } finally {
        if (inFlightRequests.get(noteId) === controller) {
          inFlightRequests.delete(noteId);
        }
      }
    },
    // Archiving: leaves Home, folder, unarchived graph; joins Archive.
    // Unarchiving: leaves Archive; joins Home, folder, graph.
    onMutate: ({ noteId, isArchived, note: passedNote }) => {
      const noteSnapshot = passedNote || findCachedNote(queryClient, noteId);
      const indices = new Map();
      for (const [key, list] of queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES })) {
        if (!Array.isArray(list)) continue;
        const idx = list.findIndex((n) => n._id === noteId);
        if (idx !== -1) indices.set(key, idx);
      }

      const applyArchiveState = (targetArchived) => (key, list) => {
        const name = listName(key);
        const item = noteSnapshot ? { ...noteSnapshot, isArchived: targetArchived } : null;

        if (targetArchived) {
          if (name === 'home' || name === 'folder') {
            return without(list, noteId);
          }
          if (name === 'graph') {
            const includeArchived = Boolean(key[2]?.includeArchived);
            if (!includeArchived) return without(list, noteId);
            return item && list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : list;
          }
          if (name === 'archived') {
            if (!item) return list;
            return list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : [...list, item];
          }
          return list;
        } else {
          if (name === 'archived') {
            return without(list, noteId);
          }
          if (name === 'home') {
            if (!item) return list;
            const belongsInHome = !item.folderId || item.showInHome === true;
            if (belongsInHome) {
              return list.some((n) => n._id === noteId)
                ? list.map((n) => (n._id === noteId ? item : n))
                : [...list, item];
            }
            return without(list, noteId);
          }
          if (name === 'folder') {
            if (!item) return list;
            const folderId = key[2];
            const belongsInFolder = Boolean(item.folderId) && String(item.folderId) === String(folderId);
            if (belongsInFolder) {
              return list.some((n) => n._id === noteId)
                ? list.map((n) => (n._id === noteId ? item : n))
                : [...list, item];
            }
            return without(list, noteId);
          }
          if (name === 'graph') {
            if (!item) return list;
            return list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : [...list, item];
          }
          return list;
        }
      };

      const context = patchNoteLists(queryClient, applyArchiveState(isArchived));

      useToastStore.getState().showToast({
        ...(isArchived ? TOAST.NOTE_ARCHIVED : TOAST.NOTE_UNARCHIVED),
        onUndo: noteId
          ? () => {
              const active = inFlightRequests.get(noteId);
              if (active) {
                active.abort();
                inFlightRequests.delete(noteId);
              }

              patchNoteLists(queryClient, (key, list) => {
                if (indices.has(key) && noteSnapshot) {
                  return insertAt(without(list, noteId), noteSnapshot, indices.get(key));
                }
                return applyArchiveState(!isArchived)(key, list);
              });

              const reverseController = new AbortController();
              inFlightRequests.set(noteId, reverseController);
              axiosInstance.put(`/update-note-archive/${noteId}`, { isArchived: !isArchived }, { signal: reverseController.signal })
                .catch((err) => {
                  if (isCanceled(err)) return;
                  patchNoteLists(queryClient, applyArchiveState(isArchived));
                  useToastStore.getState().showToast(err.response?.data?.message || "Failed to reverse archive", "error");
                })
                .finally(() => {
                  if (inFlightRequests.get(noteId) === reverseController) {
                    inFlightRequests.delete(noteId);
                  }
                });
            }
          : null,
      });

      return context;
    },
    onSuccess: () => {},
    onError: (error, _variables, context) => {
      if (isCanceled(error)) return;
      restoreNoteLists(queryClient, context);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to update note archive", "error");
    },
    onSettled: (_data, error) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
      if (error && !isCanceled(error)) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });

  const promptToggleArchive = (noteOrId, options = {}) => {
    const noteId = typeof noteOrId === 'string' ? noteOrId : noteOrId?._id;
    if (!noteId) return;

    const isArchived = typeof noteOrId === 'object' && noteOrId !== null
      ? Boolean(noteOrId.isArchived)
      : Boolean(options.isArchived);

    const note = typeof noteOrId === 'object' && noteOrId !== null ? noteOrId : null;

    if (isArchived) {
      if (options.confirmUnarchive) {
        useModalStore.getState().openConfirmModal({
          ...MODAL_MESSAGES.UNARCHIVE_NOTE,
          onConfirm: () => mutation.mutate({ noteId, isArchived: false, note }),
        });
      } else {
        mutation.mutate({ noteId, isArchived: false, note });
      }
    } else {
      useModalStore.getState().openConfirmModal({
        ...MODAL_MESSAGES.ARCHIVE_NOTE,
        onConfirm: () => mutation.mutate({ noteId, isArchived: true, note }),
      });
    }
  };

  return {
    ...mutation,
    promptToggleArchive,
  };
};

const TASK_MUTATION_KEY = ['task-toggle'];

// Ticking a checkbox on a card: rewrite that task line in the note's content. Each tick starts
// from the newest cached content and shows at once (patched into every cached list), so a quick
// second tick can't send the state from before the first one and undo it.
export const useTaskToggleMutation = () => {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: TASK_MUTATION_KEY,
    mutationFn: async ({ noteId, content }) => {
      const response = await axiosInstance.put(`/edit-note/${noteId}`, { content });
      return response.data;
    },
    onMutate: ({ noteId, content }) => patchNoteLists(queryClient, (_key, list) => (
      list.some((n) => n._id === noteId) ? list.map((n) => (n._id === noteId ? { ...n, content } : n)) : list
    )),
    onError: (error, _variables, context) => {
      restoreNoteLists(queryClient, context);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to update task", "error");
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: TASK_MUTATION_KEY }) === 1) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });

  const toggle = (note, taskIndex, taskLine) => {
    // A card tick must not race the open editor: its tab would keep the old content and a later
    // save would overwrite the tick. The note is open, so tick it there instead.
    if (useTabsStore.getState().isTabOpen(note._id)) return;
    const current = findCachedNote(queryClient, note._id) || note;
    const content = Number.isInteger(taskLine)
      ? toggleTaskAtLine(current?.content, taskLine - 1)
      : toggleTaskAt(current?.content, taskIndex);
    if (content === null) return;
    mutation.mutate({ noteId: note._id, content });
  };

  return { ...mutation, toggle };
};

// "Home" / "Un Home" on a filed note: shows it on Home as well as in its folder (showInHome)
export const useToggleShowInHomeMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables) => {
      const response = await axiosInstance.put(`/toggle-show-in-home/${noteIdOf(variables)}`, {});
      return response.data;
    },
    // The new state shows at once on every card of the note; joins or leaves Home immediately.
    // Because /toggle-show-in-home is a toggle (not idempotent), Undo coordinates with the in-flight
    // request instead of blindly aborting it, so the server never ends up flipped opposite the UI.
    onMutate: (variables) => {
      const noteId = noteIdOf(variables);
      const current = findCachedNote(queryClient, noteId);
      if (!current) return {};
      const showInHome = !current.showInHome;
      const indices = new Map();
      for (const [key, list] of queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES })) {
        if (!Array.isArray(list)) continue;
        const idx = list.findIndex((n) => n._id === noteId);
        if (idx !== -1) indices.set(key, idx);
      }

      const applyShowInHome = (targetValue) => (key, list) => {
        const item = { ...current, showInHome: targetValue };
        if (listName(key) === 'home') {
          if (targetValue) {
            return list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : insertAt(list, item, indices.get(key));
          }
          return without(list, noteId);
        }
        return list.some((n) => n._id === noteId)
          ? list.map((n) => (n._id === noteId ? item : n))
          : list;
      };

      const syncTab = (targetValue) => {
        if (useTabsStore.getState().isTabOpen(noteId)) {
          useTabsStore.getState().updateTabState(noteId, { showInHome: targetValue });
        }
      };

      const undoState = { cancelled: false, settled: false, serverShowInHome: null, serverFailed: false };
      const reverseOnServer = () => {
        axiosInstance.put(`/toggle-show-in-home/${noteId}`, {})
          .catch((err) => {
            syncTab(showInHome);
            patchNoteLists(queryClient, applyShowInHome(showInHome));
            useToastStore.getState().showToast(err.response?.data?.message || "Failed to undo Home change", "error");
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
          });
      };
      undoState.reverseOnServer = reverseOnServer;

      syncTab(showInHome);
      const patchResult = patchNoteLists(queryClient, applyShowInHome(showInHome));

      useToastStore.getState().showToast({
        ...(showInHome ? TOAST.NOTE_ADDED_TO_HOME : TOAST.NOTE_REMOVED_FROM_HOME),
        onUndo: () => {
          undoState.cancelled = true;
          syncTab(current.showInHome);
          patchNoteLists(queryClient, (key, list) => {
            if (indices.has(key)) {
              return insertAt(without(list, noteId), current, indices.get(key));
            }
            return applyShowInHome(current.showInHome)(key, list);
          });
          // Only send the reverse call right away if the first request already committed a flip.
          // If it's still in flight, onSuccess will send it once the server confirms the flip.
          if (undoState.settled && !undoState.serverFailed && undoState.serverShowInHome !== current.showInHome) {
            reverseOnServer();
          }
        },
      });

      return { ...patchResult, previousNote: current, undoState };
    },
    onSuccess: (data, variables, context) => {
      const noteId = noteIdOf(variables);
      const serverVal = data?.note?.showInHome;
      if (context?.undoState) {
        context.undoState.settled = true;
        context.undoState.serverShowInHome = serverVal;
        if (context.undoState.cancelled) {
          if (serverVal !== context.previousNote?.showInHome) {
            context.undoState.reverseOnServer();
          }
          return;
        }
      }
      if (serverVal !== undefined && noteId && useTabsStore.getState().isTabOpen(noteId)) {
        useTabsStore.getState().updateTabState(noteId, { showInHome: serverVal });
      }
    },
    onError: (error, variables, context) => {
      const noteId = noteIdOf(variables);
      if (context?.undoState) {
        context.undoState.settled = true;
        context.undoState.serverFailed = true;
        if (context.undoState.cancelled) return; // UI is already back at previousNote
      }
      if (noteId && context?.previousNote && useTabsStore.getState().isTabOpen(noteId)) {
        useTabsStore.getState().updateTabState(noteId, { showInHome: context.previousNote.showInHome });
      }
      restoreNoteLists(queryClient, context);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to update Home", "error");
    },
    onSettled: (_data, error) => {
      if (error) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });
};

export const useMoveNoteMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ noteId, targetFolderId }) => {
      const existing = inFlightRequests.get(noteId);
      if (existing) existing.abort();

      const controller = new AbortController();
      inFlightRequests.set(noteId, controller);
      try {
        const response = await axiosInstance.put(`/move-note/${noteId}`, { targetFolderId }, { signal: controller.signal });
        return response.data;
      } finally {
        if (inFlightRequests.get(noteId) === controller) {
          inFlightRequests.delete(noteId);
        }
      }
    },
    // The card leaves the old folder, updates its badge on Home immediately (instead of waiting
    // for the refetch), and arrives at the bottom of the target folder at once.
    onMutate: ({ noteId, targetFolderId }) => {
      const normalizedTarget = targetFolderId || null;
      const noteSnapshot = findCachedNote(queryClient, noteId);
      const previousFolderId = noteSnapshot?.folderId || null;
      const previousShowInHome = Boolean(noteSnapshot?.showInHome);
      const wasOnHome = !noteSnapshot?.folderId || noteSnapshot?.showInHome === true;
      const nextShowInHome = !normalizedTarget ? false : wasOnHome;
      const updated = noteSnapshot
        ? { ...noteSnapshot, folderId: normalizedTarget, showInHome: nextShowInHome }
        : null;

      const indices = new Map();
      for (const [key, list] of queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES })) {
        if (!Array.isArray(list)) continue;
        const idx = list.findIndex((n) => n._id === noteId);
        if (idx !== -1) indices.set(key, idx);
      }

      const previousBaseline = editorRegistry.getBaseline(noteId);
      const syncTabAndBaseline = (folderId, showInHome, baselineFolderId) => {
        if (useTabsStore.getState().isTabOpen(noteId)) {
          useTabsStore.getState().updateTabState(noteId, { folderId, showInHome });
        }
        const baseline = editorRegistry.getBaseline(noteId);
        if (baseline) {
          editorRegistry.setBaseline(noteId, { ...baseline, folderId: baselineFolderId });
        }
      };

      const applyMove = (folderId, showInHome, item) => (key, list) => {
        const name = listName(key);
        if (name === 'folder') {
          if (folderId && String(key[2]) === String(folderId)) {
            if (!item) return list;
            return list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : [...list, item];
          }
          return without(list, noteId);
        }
        if (name === 'home') {
          if (!folderId || showInHome) {
            if (!item) return list;
            return list.some((n) => n._id === noteId)
              ? list.map((n) => (n._id === noteId ? item : n))
              : [...list, item];
          }
          return without(list, noteId);
        }
        return list.some((n) => n._id === noteId) && item
          ? list.map((n) => (n._id === noteId ? item : n))
          : list;
      };

      syncTabAndBaseline(normalizedTarget, nextShowInHome, normalizedTarget);
      const patchResult = patchNoteLists(queryClient, applyMove(normalizedTarget, nextShowInHome, updated));

      useToastStore.getState().showToast({
        ...TOAST.NOTE_MOVED,
        onUndo: noteId
          ? () => {
              const active = inFlightRequests.get(noteId);
              if (active) {
                active.abort();
                inFlightRequests.delete(noteId);
              }

              syncTabAndBaseline(
                previousFolderId,
                previousShowInHome,
                previousBaseline?.folderId ?? previousFolderId
              );
              patchNoteLists(queryClient, (key, list) => {
                if (indices.has(key) && noteSnapshot) {
                  return insertAt(
                    list.map((n) => (n._id === noteId ? noteSnapshot : n)),
                    noteSnapshot,
                    indices.get(key)
                  );
                }
                return applyMove(previousFolderId, previousShowInHome, noteSnapshot)(key, list);
              });

              const reverseController = new AbortController();
              inFlightRequests.set(noteId, reverseController);
              axiosInstance.put(`/move-note/${noteId}`, { targetFolderId: previousFolderId }, { signal: reverseController.signal })
                .then((res) => {
                  // Moving a filed note with showInHome:false to Home and back makes the server set
                  // showInHome:true (because it came from Home). Flip it back to match the prior state.
                  const serverShowInHome = res?.data?.note?.showInHome;
                  if (previousFolderId && serverShowInHome !== undefined && Boolean(serverShowInHome) !== previousShowInHome) {
                    return axiosInstance.put(`/toggle-show-in-home/${noteId}`, {}, { signal: reverseController.signal });
                  }
                  return null;
                })
                .catch((err) => {
                  if (isCanceled(err)) return;
                  syncTabAndBaseline(normalizedTarget, nextShowInHome, normalizedTarget);
                  patchNoteLists(queryClient, applyMove(normalizedTarget, nextShowInHome, updated));
                  useToastStore.getState().showToast(err.response?.data?.message || "Failed to undo move", "error");
                  queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
                })
                .finally(() => {
                  if (inFlightRequests.get(noteId) === reverseController) {
                    inFlightRequests.delete(noteId);
                  }
                  queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
                });
            }
          : null,
      });

      return { ...patchResult, previousNote: noteSnapshot, previousBaseline };
    },
    onSuccess: (data, variables) => {
      if (variables?.noteId && variables?.targetFolderId !== undefined) {
        const nextShowInHome = data?.note?.showInHome;
        if (useTabsStore.getState().isTabOpen(variables.noteId)) {
          useTabsStore.getState().updateTabState(variables.noteId, {
            folderId: variables.targetFolderId || null,
            ...(nextShowInHome !== undefined ? { showInHome: nextShowInHome } : {}),
          });
        }
        const baseline = editorRegistry.getBaseline(variables.noteId);
        if (baseline) {
          editorRegistry.setBaseline(variables.noteId, {
            ...baseline,
            folderId: variables.targetFolderId || null,
          });
        }
      }
    },
    onError: (error, variables, context) => {
      if (isCanceled(error)) return;
      const noteId = noteIdOf(variables);
      if (noteId && context?.previousNote && useTabsStore.getState().isTabOpen(noteId)) {
        useTabsStore.getState().updateTabState(noteId, {
          folderId: context.previousNote.folderId,
          showInHome: context.previousNote.showInHome,
        });
      }
      if (noteId && context?.previousBaseline) {
        editorRegistry.setBaseline(noteId, context.previousBaseline);
      }
      restoreNoteLists(queryClient, context);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to move note", "error");
    },
    onSettled: (_data, error) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
      if (error && !isCanceled(error)) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });
};

// The cached list each orderable grid shows (Trash has no order)
const ORDER_LIST_KEYS = {
  home: () => QUERY_KEYS.HOME_NOTES,
  folder: (folderId) => QUERY_KEYS.FOLDER_NOTES(folderId),
  archive: () => QUERY_KEYS.ARCHIVED_NOTES,
};

// The visible notes (`ids`, in their new order) take over the places they held
// in the full list; notes hidden by a search keep theirs. The server does the
// same (note-order.service reorderList), so the cache matches what it saves.
const reorderInPlace = (notes, ids) => {
  const moved = new Set(ids);
  const byId = new Map(notes.map((n) => [n._id, n]));
  let next = 0;
  return notes.map((n) => (moved.has(n._id) ? byId.get(ids[next++]) : n));
};

// A drag in one list: { list: 'home' | 'folder' | 'archive', folderId, ids }.
// The cache is updated before anything is awaited, so the grid shows the drop
// on the very next frame.
export const useReorderNotesMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ list, folderId, ids }) => {
      const response = await axiosInstance.put('/reorder-notes', { list, folderId, ids });
      return response.data;
    },
    onMutate: async ({ list, folderId, ids }) => {
      const queryKey = ORDER_LIST_KEYS[list](folderId);
      const previousNotes = queryClient.getQueryData(queryKey);
      if (previousNotes) queryClient.setQueryData(queryKey, reorderInPlace(previousNotes, ids));
      // revert: false — a cancelled fetch would otherwise put back the list from before this drop
      await queryClient.cancelQueries({ queryKey }, { revert: false });
      return { previousNotes, queryKey };
    },
    onError: (err, _variables, context) => {
      if (context?.previousNotes) {
        queryClient.setQueryData(context.queryKey, context.previousNotes);
      }
      useToastStore.getState().showToast(err.response?.data?.message || "Failed to reorder notes", "error");
    },
    onSettled: (_data, _error, _variables, context) => {
      if (context?.queryKey) queryClient.invalidateQueries({ queryKey: context.queryKey });
    },
  });
};

export const useRestoreNoteMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables) => {
      const noteId = typeof variables === 'string' ? variables : variables?._id;
      const response = await axiosInstance.put(`/restore-note/${noteId}`);
      return response.data;
    },
    onMutate: (variables) => {
      const noteId = typeof variables === 'string' ? variables : variables?._id;
      const noteSnapshot = typeof variables === 'object' && variables !== null
        ? variables
        : findCachedNote(queryClient, noteId);

      const context = patchNoteLists(queryClient, (key, list) => {
        const name = listName(key);
        if (name === 'trash') {
          return without(list, noteId);
        }
        if (noteSnapshot && !list.some((n) => n._id === noteId)) {
          const restoredNote = { ...noteSnapshot, isDeleted: false, deletedAt: null };
          if (noteSnapshot.isArchived) {
            if (name === 'archived') {
              return [...list, restoredNote];
            }
            if (name === 'graph' && Boolean(key[2]?.includeArchived)) {
              return [...list, restoredNote];
            }
          } else {
            if (name === 'home' && (!noteSnapshot.folderId || noteSnapshot.showInHome)) {
              return [...list, restoredNote];
            }
            if (name === 'folder' && noteSnapshot.folderId && String(key[2]) === String(noteSnapshot.folderId)) {
              return [...list, restoredNote];
            }
            if (name === 'graph') {
              return [...list, restoredNote];
            }
          }
        }
        return list;
      });
      useToastStore.getState().showToast(TOAST.NOTE_RESTORED);
      return context;
    },
    onSuccess: (data, variables) => {
      const noteId = typeof variables === 'string' ? variables : variables?._id;
      // Re-indexing runs after the restore replies; a failure still shows, a moment later
      if (data?.indexing) {
        noteIndexingFailed(noteId).then((failed) => {
          if (failed) useToastStore.getState().showToast("Note restored. Embedding failed.", "warning");
        });
      }
    },
    onError: (error, _variables, context) => {
      restoreNoteLists(queryClient, context);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to restore note", "error");
    },
    onSettled: (_data, error) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDER_NOTE_COUNTS });
      if (error) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });
};

const pendingPermanentNoteDeletes = new Set();

// Hides the note from Trash at once and waits for the Undo toast to finish (timeout, tap-to-dismiss,
// or eviction past MAX_TOASTS) before sending DELETE /delete-trash-note/:noteId. Clicking Undo or
// closing/refreshing the tab before then leaves the note untouched on the server.
export const useDeleteTrashNotePermanentMutation = () => {
  const queryClient = useQueryClient();

  const mutate = (noteId) => {
    if (!noteId || pendingPermanentNoteDeletes.has(noteId)) return;
    pendingPermanentNoteDeletes.add(noteId);

    const trashList = queryClient.getQueryData(QUERY_KEYS.TRASH_NOTES);
    const trashIndex = Array.isArray(trashList) ? trashList.findIndex((n) => n._id === noteId) : -1;
    const noteSnapshot = trashIndex !== -1 ? trashList[trashIndex] : findCachedNote(queryClient, noteId);

    patchNoteLists(queryClient, (key, list) => (
      listName(key) === 'trash' ? without(list, noteId) : list
    ));

    let committed = false;
    let cancelled = false;

    const restoreToTrash = () => {
      if (!noteSnapshot) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TRASH_NOTES });
        return;
      }
      patchNoteLists(queryClient, (key, list) => (
        listName(key) === 'trash' ? insertAt(list, noteSnapshot, trashIndex) : list
      ));
    };

    useToastStore.getState().showToast({
      ...TOAST.NOTE_DELETED_PERMANENT,
      onUndo: () => {
        if (committed) {
          useToastStore.getState().showToast("Already deleted permanently", "warning");
          return;
        }
        cancelled = true;
        pendingPermanentNoteDeletes.delete(noteId);
        restoreToTrash();
      },
      onDismiss: (reason) => {
        if (reason === 'undo' || cancelled || committed) {
          pendingPermanentNoteDeletes.delete(noteId);
          return;
        }
        committed = true;
        axiosInstance.delete(`/delete-trash-note/${noteId}`)
          .then((response) => {
            if (hasEmbeddingIssue(response.data)) {
              useToastStore.getState().showToast("Note deleted permanently. Embedding cleanup failed.", "warning");
            }
          })
          .catch((error) => {
            restoreToTrash();
            useToastStore.getState().showToast(error.response?.data?.message || "Failed to permanently delete note", "error");
          })
          .finally(() => {
            pendingPermanentNoteDeletes.delete(noteId);
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TRASH_NOTES });
          });
      },
    });
  };

  return { mutate };
};
