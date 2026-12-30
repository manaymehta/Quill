/**
 * Core Toast Presets and Confirmation Modal Configurations.
 * 
 * Only holds constants for actions with custom dock labels/Undo
 * and shared modal dialogs. Standard dynamic errors flow naturally
 * via showToast(errorMessage, 'error').
 */

export const TOAST = {
  TAB_OPEN_WARNING: {
    label: 'Close editor tab to delete',
    message: 'Close editor tab to delete',
    type: 'warning',
  },
  NOTE_DELETED: {
    label: 'Deleted',
    message: 'Note moved to Trash',
    type: 'delete',
  },
  NOTE_ADDED_TO_HOME: {
    label: 'Added to Home',
    message: 'Note added to Home',
    type: 'success',
  },
  NOTE_REMOVED_FROM_HOME: {
    label: 'Removed from Home',
    message: 'Note removed from Home',
    type: 'success',
  },
  NOTE_ARCHIVED: {
    label: 'Archived',
    message: 'Note archived',
    type: 'archive',
  },
  NOTE_UNARCHIVED: {
    label: 'Unarchived',
    message: 'Note unarchived',
    type: 'success',
  },
  NOTE_MOVED: {
    label: 'Moved',
    message: 'Note moved',
    type: 'success',
  },
  NOTE_RESTORED: {
    label: 'Restored',
    message: 'Note restored',
    type: 'success',
  },
  NOTE_DELETED_PERMANENT: {
    label: 'Deleted permanently',
    message: 'Note deleted permanently',
    type: 'delete',
  },
  FOLDER_CREATED: {
    label: 'Created',
    message: 'Folder created',
    type: 'success',
  },
  FOLDER_DELETED: {
    label: 'Deleted',
    message: 'Folder moved to Trash',
    type: 'delete',
  },
  FOLDER_RESTORED: {
    label: 'Restored',
    message: 'Folder restored',
    type: 'success',
  },
  FOLDER_DELETED_PERMANENT: {
    label: 'Deleted permanently',
    message: 'Folder deleted permanently',
    type: 'delete',
  },
};

export const MODAL_MESSAGES = {
  DELETE_NOTE: {
    title: 'Delete note?',
    message: 'This moves the note to Trash.',
    confirmLabel: 'Yes',
    variant: 'danger',
  },
  ARCHIVE_NOTE: {
    title: 'Archive note?',
    message: 'This moves the note to Archive.',
    confirmLabel: 'Archive',
    variant: 'warning',
  },
  UNARCHIVE_NOTE: {
    title: 'Unarchive note?',
    message: 'This moves the note back to Home.',
    confirmLabel: 'Unarchive',
    variant: 'warning',
  },
  PERMANENT_DELETE_NOTE: {
    title: 'Delete permanently?',
    message: 'Deletes this note forever once the Undo toast closes (about 5 seconds).',
    confirmLabel: 'Delete forever',
    variant: 'danger',
  },
  PERMANENT_DELETE_FOLDER: (folderName) => ({
    title: 'Delete folder permanently?',
    message: `Deletes "${folderName}" and its contents forever once the Undo toast closes (about 5 seconds).`,
    confirmLabel: 'Delete forever',
    variant: 'danger',
  }),
  DISCARD_UNSAVED_CHANGES: {
    title: 'Discard unsaved changes?',
    message: 'This note has unsaved changes. Closing this tab will discard them.',
    confirmLabel: 'Discard',
    variant: 'danger',
  },
};
