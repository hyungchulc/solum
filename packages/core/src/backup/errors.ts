/** The user can do something about it, so the message goes to them. */
export class BackupError extends Error {}

/** What the user has decided about is something else by now. They have to look at it again. */
export class StaleBackupError extends BackupError {}
