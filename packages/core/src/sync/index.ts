// What sync of @solum/core offers, one folder to one file so two domains do not touch the same export list.
export { SYNC_KINDS, type SyncKind } from "./contents.js";
export { SyncFolder } from "./folder.js";
export { FolderSync, startSync, SYNC_KEY, type SyncChoice, type SyncConflict, type SyncLook, type SyncProblem, type SyncStart, type SyncStatus, type SyncWait } from "./folderSync.js";

