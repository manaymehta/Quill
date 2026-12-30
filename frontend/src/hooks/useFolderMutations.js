import { useMutation, useQueryClient } from '@tanstack/react-query';
import axiosInstance from '../utils/axiosInstance';
import { QUERY_KEYS } from './useNotesQuery';
import { useToastStore } from '../store/useToastStore';
import { getSubtreeIds } from '../utils/folderHierarchy';
import { TOAST } from '../constants/toastMessages';

const insertAt = (list, item, index) => {
  if (!item || list.some((entry) => entry._id === item._id)) return list;
  const targetIndex = typeof index === 'number' && index >= 0 && index <= list.length ? index : list.length;
  const next = [...list];
  next.splice(targetIndex, 0, item);
  return next;
};

export const useCreateFolderMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, parentId, color, icon }) => {
      const response = await axiosInstance.post('/create-folder', {
        name,
        parentId: parentId || null,
        color,
        icon,
      });
      return response.data;
    },
    // Shows a guarded placeholder immediately (isPending: true disables server-bound actions until
    // the real MongoDB _id returns and replaces it in place).
    onMutate: ({ name, parentId, color, icon }) => {
      const normalizedParentId = parentId || null;
      const tempId = `temp-folder-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const previous = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
      const siblings = Array.isArray(previous)
        ? previous.filter((f) => (f.parentId || null) === normalizedParentId)
        : [];
      const maxOrder = siblings.reduce((max, f) => Math.max(max, Number.isFinite(f.orderIndex) ? f.orderIndex : -1), -1);
      const tempFolder = {
        _id: tempId,
        name: name.trim(),
        parentId: normalizedParentId,
        color: color || '#e85d56',
        icon: icon || '📁',
        orderIndex: maxOrder + 1,
        isPending: true,
      };
      if (Array.isArray(previous)) {
        queryClient.setQueryData(QUERY_KEYS.FOLDERS, [...previous, tempFolder]);
      } else {
        queryClient.setQueryData(QUERY_KEYS.FOLDERS, [tempFolder]);
      }
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.FOLDERS, exact: true }, { revert: false });
      useToastStore.getState().showToast(TOAST.FOLDER_CREATED);
      return { tempId };
    },
    onSuccess: (data, _variables, context) => {
      const realFolder = data?.folder;
      if (!realFolder) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
        return;
      }
      const current = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
      if (!Array.isArray(current)) {
        queryClient.setQueryData(QUERY_KEYS.FOLDERS, [realFolder]);
        return;
      }
      const hasTemp = current.some((f) => f._id === context?.tempId);
      const next = hasTemp
        ? current.map((f) => (f._id === context.tempId ? realFolder : f))
        : (current.some((f) => f._id === realFolder._id) ? current : [...current, realFolder]);
      queryClient.setQueryData(QUERY_KEYS.FOLDERS, next);
    },
    onError: (error, _variables, context) => {
      if (context?.tempId) {
        const current = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
        if (Array.isArray(current)) {
          queryClient.setQueryData(QUERY_KEYS.FOLDERS, current.filter((f) => f._id !== context.tempId));
        }
      }
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to create folder", "error");
    },
    onSettled: (_data, error) => {
      if (error) queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
    },
  });
};

export const useEditFolderMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ folderId, patch }) => {
      const response = await axiosInstance.put(`/edit-folder/${folderId}`, patch);
      return response.data;
    },
    // The new name or colour shows at once (the row used to flash the old name until the refetch)
    onMutate: ({ folderId, patch }) => {
      const previous = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
      if (Array.isArray(previous)) {
        queryClient.setQueryData(QUERY_KEYS.FOLDERS, previous.map((f) => (f._id === folderId ? { ...f, ...patch } : f)));
      }
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.FOLDERS, exact: true }, { revert: false });
      return { previous };
    },
    onError: (error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(QUERY_KEYS.FOLDERS, context.previous);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to update folder", "error");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
    },
  });
};

export const useDeleteFolderMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ folderId }) => {
      const response = await axiosInstance.delete(`/delete-folder/${folderId}`);
      return response.data;
    },
    // Removes the folder subtree and its notes immediately, adds the root to Trash, and coordinates
    // Undo with the in-flight transaction so restoring never races an uncommitted delete.
    onMutate: ({ folderId }) => {
      const previousFolders = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
      const previousTrashFolders = queryClient.getQueryData(QUERY_KEYS.TRASH_FOLDERS);
      const previousCounts = queryClient.getQueryData(QUERY_KEYS.FOLDER_NOTE_COUNTS);
      const previousNoteQueries = queryClient.getQueriesData({ queryKey: QUERY_KEYS.NOTES });

      const folders = Array.isArray(previousFolders) ? previousFolders : [];
      const subtreeIdList = getSubtreeIds(folders, folderId);
      const subtreeIds = new Set(subtreeIdList.map(String));
      if (subtreeIds.size === 0) subtreeIds.add(String(folderId));
      const rootFolder = folders.find((f) => String(f._id) === String(folderId));

      const applyDelete = () => {
        if (Array.isArray(previousFolders)) {
          queryClient.setQueryData(
            QUERY_KEYS.FOLDERS,
            previousFolders.filter((f) => !subtreeIds.has(String(f._id)))
          );
        }
        if (rootFolder && Array.isArray(previousTrashFolders)) {
          const directNoteCount = previousCounts?.[String(folderId)] || 0;
          const directSubfolderCount = folders.filter(
            (f) => String(f.parentId) === String(folderId) && !f.isDeleted
          ).length;
          const trashedRoot = {
            ...rootFolder,
            isDeleted: true,
            isDeletedRoot: true,
            deletedAt: new Date().toISOString(),
            noteCount: directNoteCount,
            subfolderCount: directSubfolderCount,
          };
          queryClient.setQueryData(
            QUERY_KEYS.TRASH_FOLDERS,
            previousTrashFolders.some((f) => String(f._id) === String(folderId))
              ? previousTrashFolders
              : [trashedRoot, ...previousTrashFolders]
          );
        }
        if (previousCounts && typeof previousCounts === 'object') {
          const nextCounts = { ...previousCounts };
          for (const id of subtreeIds) delete nextCounts[id];
          queryClient.setQueryData(QUERY_KEYS.FOLDER_NOTE_COUNTS, nextCounts);
        }
        for (const [key, list] of previousNoteQueries) {
          if (!Array.isArray(list)) continue;
          const name = key[1];
          if (name === 'trash') continue;
          if (name === 'folder' && subtreeIds.has(String(key[2]))) {
            queryClient.setQueryData(key, []);
          } else {
            const next = list.filter((n) => !n.folderId || !subtreeIds.has(String(n.folderId)));
            if (next.length !== list.length) queryClient.setQueryData(key, next);
          }
        }
      };

      const restoreSnapshots = () => {
        if (previousFolders !== undefined) queryClient.setQueryData(QUERY_KEYS.FOLDERS, previousFolders);
        if (previousTrashFolders !== undefined) queryClient.setQueryData(QUERY_KEYS.TRASH_FOLDERS, previousTrashFolders);
        if (previousCounts !== undefined) queryClient.setQueryData(QUERY_KEYS.FOLDER_NOTE_COUNTS, previousCounts);
        previousNoteQueries.forEach(([key, data]) => queryClient.setQueryData(key, data));
      };

      applyDelete();
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.FOLDERS, exact: true }, { revert: false });
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.TRASH_FOLDERS, exact: true }, { revert: false });
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.NOTES }, { revert: false });

      const undoState = { cancelled: false, settled: false, serverFailed: false };
      const reverseOnServer = () => {
        axiosInstance.put(`/restore-folder/${folderId}`)
          .then(() => {
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
          })
          .catch((err) => {
            applyDelete();
            useToastStore.getState().showToast(err.response?.data?.message || "Failed to undo folder delete", "error");
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
          });
      };
      undoState.reverseOnServer = reverseOnServer;

      useToastStore.getState().showToast({
        ...TOAST.FOLDER_DELETED,
        onUndo: () => {
          undoState.cancelled = true;
          restoreSnapshots();
          if (undoState.settled && !undoState.serverFailed) {
            reverseOnServer();
          }
        },
      });

      return { previousFolders, previousTrashFolders, previousCounts, previousNoteQueries, restoreSnapshots, undoState };
    },
    onSuccess: (_data, _variables, context) => {
      if (context?.undoState) {
        context.undoState.settled = true;
        if (context.undoState.cancelled) {
          context.undoState.reverseOnServer();
        }
      }
    },
    onError: (error, _variables, context) => {
      if (context?.undoState) {
        context.undoState.settled = true;
        context.undoState.serverFailed = true;
        if (context.undoState.cancelled) return;
      }
      context?.restoreSnapshots?.();
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to delete folder", "error");
    },
    onSettled: (_data, error, _variables, context) => {
      if (error && !context?.undoState?.cancelled) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
      }
    },
  });
};

export const useReorderFoldersMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ parentId, updates }) => {
      const response = await axiosInstance.put('/reorder-folders', { parentId: parentId || null, updates });
      return response.data;
    },
    onMutate: async ({ updates }) => {
      const previous = queryClient.getQueryData(QUERY_KEYS.FOLDERS);
      if (Array.isArray(previous) && Array.isArray(updates)) {
        const orderById = new Map(updates.map((u) => [String(u._id), u.orderIndex]));
        const next = previous
          .map((f) => (orderById.has(String(f._id)) ? { ...f, orderIndex: orderById.get(String(f._id)) } : f))
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
        queryClient.setQueryData(QUERY_KEYS.FOLDERS, next);
      }
      await queryClient.cancelQueries({ queryKey: QUERY_KEYS.FOLDERS, exact: true }, { revert: false });
      return { previous };
    },
    onError: (error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(QUERY_KEYS.FOLDERS, context.previous);
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to reorder folders", "error");
    },
    onSettled: (_data, error) => {
      if (error) queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
    },
  });
};

export const useRestoreFolderMutation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (folderId) => {
      const response = await axiosInstance.put(`/restore-folder/${folderId}`);
      return response.data;
    },
    onMutate: (folderId) => {
      const previousTrashFolders = queryClient.getQueryData(QUERY_KEYS.TRASH_FOLDERS);
      if (Array.isArray(previousTrashFolders)) {
        queryClient.setQueryData(
          QUERY_KEYS.TRASH_FOLDERS,
          previousTrashFolders.filter((f) => String(f._id) !== String(folderId))
        );
      }
      queryClient.cancelQueries({ queryKey: QUERY_KEYS.TRASH_FOLDERS, exact: true }, { revert: false });
      useToastStore.getState().showToast(TOAST.FOLDER_RESTORED);
      return { previousTrashFolders };
    },
    onError: (error, _variables, context) => {
      if (context?.previousTrashFolders !== undefined) {
        queryClient.setQueryData(QUERY_KEYS.TRASH_FOLDERS, context.previousTrashFolders);
      }
      useToastStore.getState().showToast(error.response?.data?.message || "Failed to restore folder", "error");
    },
    onSettled: () => {
      // Subtree folders/notes and any reparented root come back from the server.
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.FOLDERS });
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.NOTES });
    },
  });
};

const pendingPermanentFolderDeletes = new Set();

// Hides the folder from Trash at once and waits for the Undo toast to finish (timeout, tap-to-dismiss,
// or eviction past MAX_TOASTS) before sending DELETE /delete-folder-permanent/:folderId. Clicking Undo
// or closing/refreshing the tab before then leaves the folder untouched on the server.
export const useDeleteFolderPermanentMutation = () => {
  const queryClient = useQueryClient();

  const mutate = (folderId) => {
    if (!folderId || pendingPermanentFolderDeletes.has(folderId)) return;
    pendingPermanentFolderDeletes.add(folderId);

    const trashFolders = queryClient.getQueryData(QUERY_KEYS.TRASH_FOLDERS);
    const trashIndex = Array.isArray(trashFolders)
      ? trashFolders.findIndex((f) => String(f._id) === String(folderId))
      : -1;
    const folderSnapshot = trashIndex !== -1 ? trashFolders[trashIndex] : null;

    if (Array.isArray(trashFolders)) {
      queryClient.setQueryData(
        QUERY_KEYS.TRASH_FOLDERS,
        trashFolders.filter((f) => String(f._id) !== String(folderId))
      );
    }
    queryClient.cancelQueries({ queryKey: QUERY_KEYS.TRASH_FOLDERS, exact: true }, { revert: false });

    let committed = false;
    let cancelled = false;

    const restoreToTrash = () => {
      if (!folderSnapshot) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TRASH_FOLDERS });
        return;
      }
      const current = queryClient.getQueryData(QUERY_KEYS.TRASH_FOLDERS);
      if (Array.isArray(current)) {
        queryClient.setQueryData(QUERY_KEYS.TRASH_FOLDERS, insertAt(current, folderSnapshot, trashIndex));
      } else {
        queryClient.setQueryData(QUERY_KEYS.TRASH_FOLDERS, [folderSnapshot]);
      }
    };

    useToastStore.getState().showToast({
      ...TOAST.FOLDER_DELETED_PERMANENT,
      onUndo: () => {
        if (committed) {
          useToastStore.getState().showToast("Already deleted permanently", "warning");
          return;
        }
        cancelled = true;
        pendingPermanentFolderDeletes.delete(folderId);
        restoreToTrash();
      },
      onDismiss: (reason) => {
        if (reason === 'undo' || cancelled || committed) {
          pendingPermanentFolderDeletes.delete(folderId);
          return;
        }
        committed = true;
        axiosInstance.delete(`/delete-folder-permanent/${folderId}`)
          .catch((error) => {
            restoreToTrash();
            useToastStore.getState().showToast(error.response?.data?.message || "Failed to permanently delete folder", "error");
          })
          .finally(() => {
            pendingPermanentFolderDeletes.delete(folderId);
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TRASH_FOLDERS });
            queryClient.invalidateQueries({ queryKey: QUERY_KEYS.TRASH_NOTES });
          });
      },
    });
  };

  return { mutate };
};
