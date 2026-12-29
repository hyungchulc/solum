/** The user can do something about it, so the message goes to them. */
export class BackupError extends Error {}

/** The backup was thrown away, because Solum ends or the user has stopped the job. */
export class StoppedBackupError extends BackupError {}

/** What the user has decided about is something else by now. They have to look at it again. */
export class StaleBackupError extends BackupError {}
