import {
  BACKUP_JOB_ID, BackupError, createBackup, getBackupSettings, listBackups, previewRestore, restoreBackup, saveBackupSettings,
  verifyBackup, type OneDb, type SchedulerEngine,
} from "@solum/core";

/** Keeps the scheduler's backup job in step with the backup settings. */
export async function syncBackupJob(db: OneDb, scheduler: SchedulerEngine) {
  const settings = getBackupSettings(db);
  const job = await scheduler.getJob(BACKUP_JOB_ID);
  if (!job) {
    if (!settings.automatic) return;
    await scheduler.registerJob({
      id: BACKUP_JOB_ID, name: "Workspace Backup", type: "backup", schedule: settings.schedule, owner: "solum_daemon",
      enabled: true, description: "Backs up the workspace to the backup folder and keeps the chosen number of backups.",
    });
    return;
  }
  if (job.schedule !== settings.schedule) await scheduler.setSchedule(BACKUP_JOB_ID, settings.schedule);
  if (job.enabled !== settings.automatic) await scheduler.toggleJob(BACKUP_JOB_ID, settings.automatic);
}

export function backupRunner(db: OneDb) {
  return async () => {
    const backup = await createBackup(db, { kind: "scheduled" });
    const { counts } = backup.manifest;
    return {
      summary: `Backed up ${counts.records} records, ${counts.attachments} attachments and ${counts.memoryPages} memory pages to ${backup.id}.`
        + (backup.pruned.length ? ` Removed older backups: ${backup.pruned.length}.` : ""),
      metrics: { records: counts.records, attachments: counts.attachments, memoryPages: counts.memoryPages, removedBackups: backup.pruned.length },
    };
  };
}

export async function backupStatus(db: OneDb, scheduler: SchedulerEngine) {
  const settings = getBackupSettings(db);
  const { directory, backups } = await listBackups(db);
  const next = settings.automatic ? (await scheduler.nextRuns())[BACKUP_JOB_ID] ?? null : null;
  const job = await scheduler.getJob(BACKUP_JOB_ID);
  return {
    settings,
    directory,
    backups,
    nextRun: next,
    lastScheduledRun: job?.lastRunAt ? { at: job.lastRunAt, status: job.lastStatus, summary: job.lastSummary } : null,
    included: ["solum.db", "uploads", "memory-forest", "llm-wiki", "memory-plugins"],
    excluded: ["credentials"],
  };
}

/** After a restore, the memory and the scheduler follow what the restored settings say. */
export async function restoreAndReload(ctx: { db: OneDb; scheduler: SchedulerEngine; followSettings(): Promise<void> }, id: unknown, confirm: unknown) {
  const result = await restoreBackup(ctx.db, id, {
    confirm: confirm === true,
    reopen: async () => {
      await ctx.scheduler.init();
      await ctx.followSettings();
    },
  });
  await syncBackupJob(ctx.db, ctx.scheduler);
  return result;
}

export { BackupError, createBackup, previewRestore, saveBackupSettings, verifyBackup };
