import { chmod, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startChannels, startScheduler, vaultFor, VaultError, type Vault } from "@solum/core";
import { createSolumContext, type SolumContext } from "./app.js";

/**
 * The workspace behind the daemon, which can be locked while the vault is on (#16).
 *
 * While it is locked there is no open database: the daemon answers only the vault routes, and the scheduler and channels
 * do not run. Unlocking opens the workspace, and locking or stopping seals the database again.
 */
export class VaultRuntime {
  readonly workspaceDir: string;
  readonly vault: Vault;
  ctx: SolumContext | undefined;
  port: number;
  private stopScheduler: () => Promise<void> = async () => {};
  private stopChannels: () => Promise<void> = async () => {};
  private background = false;
  private queue: Promise<unknown> = Promise.resolve();

  private finishRestore: boolean;

  private constructor(workspaceDir: string, port: number, finishRestore = false) {
    this.finishRestore = finishRestore;
    this.workspaceDir = workspaceDir;
    this.port = port;
    this.vault = vaultFor(workspaceDir);
  }

  static async open(options: { workspaceDir?: string; port?: number; finishRestore?: boolean } = {}): Promise<VaultRuntime> {
    const chosen = options.workspaceDir || process.env.SOLUM_WORKSPACE_DIR;
    const workspaceDir = path.resolve(chosen || path.join(os.homedir(), ".solum"));
    await mkdir(workspaceDir, { recursive: true, mode: 0o700 });
    if (!chosen) await chmod(workspaceDir, 0o700);
    const port = options.port ?? (Number(process.env.SOLUM_PORT) || 47821);
    const runtime = new VaultRuntime(workspaceDir, port, options.finishRestore);
    if (!runtime.vault.needsUnlock()) runtime.ctx = await runtime.openContext();
    return runtime;
  }

  private openContext() {
    return createSolumContext({ workspaceDir: this.workspaceDir, port: this.port, finishRestore: this.finishRestore });
  }

  get locked() {
    return !this.ctx;
  }

  /** Starts the scheduler and channels once the port is ours. They wait while the workspace is locked. */
  async startBackground() {
    this.background = true;
    if (this.ctx) this.runBackground(this.ctx);
  }

  private runBackground(ctx: SolumContext) {
    this.stopScheduler = startScheduler(ctx.scheduler, async () => {
      await ctx.followSettings();
      // While the connected folder is away, jobs wait. They would work on the built-in one instead.
      return ctx.memoryHub.unavailableDir() ? null : ctx.memoryHub;
    });
    this.stopChannels = startChannels(ctx.channels);
  }

  private async haltBackground() {
    const stopped = Promise.all([this.stopScheduler(), this.stopChannels()]);
    this.stopScheduler = async () => {};
    this.stopChannels = async () => {};
    await stopped;
  }

  /** One vault change at a time, so a lock and an unlock cannot cross. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  unlock(passphrase: unknown) {
    return this.serial(async () => {
      this.vault.unlock(passphrase);
      if (!this.ctx) {
        this.vault.unsealDatabase();
        try {
          this.ctx = await this.openContext();
          this.ctx.port = this.port;
          this.ctx.mcpEndpointUrl = "http://127.0.0.1:" + this.port + "/mcp";
        } catch (error) {
          this.vault.forget();
          throw error;
        }
        if (this.background) this.runBackground(this.ctx);
      }
      return this.vault.status();
    });
  }

  /** Seals the database and removes its plain file. Attachments are already encrypted. */
  lock() {
    return this.serial(async () => {
      if (!this.vault.enabled) throw new VaultError("The vault is off.", 409);
      if (!this.ctx) return this.vault.status();
      await this.closeAndSeal(true);
      return this.vault.status();
    });
  }

  private async closeAndSeal(removePlain: boolean) {
    const ctx = this.ctx!;
    await this.haltBackground();
    await ctx.repriseImport.close();
    this.vault.sealDatabase(ctx.db.sqlite);
    ctx.db.close();
    this.ctx = undefined;
    if (removePlain) this.vault.removePlainDatabase(ctx.db.dbPath);
    this.vault.forget();
  }

  enable(passphrase: unknown) {
    return this.serial(async () => {
      const ctx = this.requireOpen();
      this.vault.enable(passphrase, ctx.db.sqlite);
      return this.vault.status();
    });
  }

  disable(passphrase: unknown) {
    return this.serial(async () => {
      const ctx = this.requireOpen();
      this.vault.disable(passphrase, ctx.db.sqlite);
      return this.vault.status();
    });
  }

  private requireOpen(): SolumContext {
    if (!this.ctx) throw new VaultError("The vault is locked. Unlock it with its passphrase.", 423);
    return this.ctx;
  }

  /** Stops the workspace. With the vault on and "seal when Solum stops", the plain database goes. */
  async stop() {
    await this.queue.catch(() => {});
    if (!this.ctx) return;
    if (this.vault.enabled && this.vault.unlocked && this.vault.status().sealOnStop) {
      await this.closeAndSeal(true);
      return;
    }
    await this.haltBackground();
    await this.ctx.repriseImport.close();
    if (this.vault.enabled && this.vault.unlocked) this.vault.sealDatabase(this.ctx.db.sqlite);
    this.ctx.db.close();
    this.ctx = undefined;
    this.vault.forget();
  }
}
