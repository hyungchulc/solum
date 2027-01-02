#!/usr/bin/env node
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getSettings, isIncognito, KeepAwake, lookAtRights, noteQuit, passwordGate, Recordings, RecordSearch, REMOVING, startCalendars, startChannels, startChatQueue, startDiskSpace, startIndexing, startLimitWatch, startScheduler, startSync, useAppleModel } from "@solum/core";
import { createSolumContext, createSolumServer, isTrustedLocalHttpRequest, resumeHome, type SolumContext } from "./app.js";
import { afterManagedSetup,managedSetupReady } from "./managedSetup.js";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";
import { keepErrors } from "./errorLog.js";
import { allowManagedHttp, announceManagedReady, managedProgress, readManagedLaunch, type ManagedLaunch } from "./managedLaunch.js";
import { callOffRestore } from "./callOffRestore.js";
import { TaskLifecycle } from "./taskLifecycle.js";
import { chatsNow } from "./activity.js";
import { startModelLooks } from "./modelUpdateRoutes.js";
import { DEVICE_SYNC } from "./sync.js";
import { DaemonSpeechOwner,installedCaptureHelper,installedMeetingHelper,installedSpeechHelper,NativeSpeechService } from "./nativeSpeechOwner.js";
import { NativeCaptureOwner, startCaptureHelper } from "./nativeCaptureOwner.js";
import { NativeMeetingOwner, startMeetingHelper } from "./nativeMeetingOwner.js";
import { FileHelper } from "./fileHelper.js";
import { movieFrameReader } from "./movieFrames.js";
import { LocalSpeech } from "./localSpeech.js";
import { closeGoogleConnections } from "./connectors.js";
import { withProgramFolders } from "./programFolders.js";
import { bindAiInstallerShutdown } from "./aiInstallerShutdown.js";

const port = Number(process.env.SOLUM_PORT) || 47821;
const workspace = path.resolve(process.env.SOLUM_WORKSPACE_DIR || path.join(os.homedir(), ".solum"));
// Own the port before constructing a database, applying a restore, loading
// plugins, creating directories or otherwise touching a workspace.
let managed: ManagedLaunch | undefined;
const starting: http.RequestListener = (req, res) => {
  if (!allowManagedHttp(req, res, managed?.verifyHttpToken)) return;
  if (managed && !isTrustedLocalHttpRequest(req)) {
    res.writeHead(403, { "Content-Type": "application/json", "Connection": "close" });
    res.end('{"error":"Only Solum and local programs may use this server."}');
    return;
  }
  res.writeHead(503, { "Content-Type": "application/json", "Connection": "close" });
  res.end('{"error":"Solum is starting."}');
};
const server = http.createServer(starting);
let ctx: SolumContext | undefined;
let release: (() => void) | undefined;
let errors: ReturnType<typeof keepErrors> | undefined;
let stopScheduler = async () => {};
let stopChannels = async () => {};
let stopChatQueue = async () => {};
let stopSetupWatch = async () => {};
let stopCalendars = async () => {};
let stopModelLooks = async () => {};
let stopIndexing = async () => {};
let stopSync = async () => {};
let stopUpdates = async () => {};
let stopDiskSpace = () => {};
let stopLimitWatch = async () => {};
let stopAiInstaller = async () => {};
let stopping = false;
let ready = false;
let shuttingDown = false;
/** The app has gone without asking for the end, so this run counts as cut off, however orderly it ends. */
let cutOff = false;
let startupDeadline: ReturnType<typeof setTimeout> | undefined;

// Keep the lease closure (and its database) alive up to process termination.
// Plugin timers, sockets and even exit handlers must not outlive ownership.
function exitDaemon(code: number): never {
  void release;
  process.exit(code);
}

function shutdown() {
  stopping = true;
  // Only for the owner of the workspace. If this end takes too long, the next start does not take it for a crash.
  if (release && !cutOff) try { noteQuit(workspace); } catch { /* The end goes on. */ }
  if (!ready) {
    // If a plugin or restore hangs during startup, the launcher must not be
    // left with an indefinitely unresponsive child. The restore journal and
    // OS lock survive/release according to their own crash semantics.
    startupDeadline ??= setTimeout(() => exitDaemon(1), 5_000);
    startupDeadline.unref();
    return;
  }
  if (shuttingDown) return;
  clearTimeout(startupDeadline);
  shuttingDown = true;
  stopDiskSpace();
  ctx?.closing?.abort();
  ctx?.keepAwake?.stop();
  const installerStopped = stopAiInstaller();
  // First, because the others wait for what they are at, and that can be a question of the keychain that nobody answers.
  const passwordsStopped = ctx && !ctx.recoveryOnly ? passwordGate(ctx.db.workspaceDir).stop() : Promise.resolve();
  const googleStopped=ctx&&!ctx.recoveryOnly?closeGoogleConnections(ctx.db):Promise.resolve();
  ctx?.appPlugins.close();
  // Stop accepting/writing new work. Keep the lease until existing work is
  // drained and the database is closed; a crash releases it automatically.
  const stopped = Promise.all([stopSetupWatch(), stopScheduler(), stopChannels(), stopChatQueue(), stopSync(), stopCalendars(), stopLimitWatch(), stopModelLooks(), stopUpdates(), stopIndexing(), ctx?.fileReading.close(), ctx?.comingFiles.close(), ctx?.repriseImport.close(), ctx?.dataExport.close(), ctx?.notionImport.close(), ctx?.mcpServers.close(), ctx?.modelDownloads.close(), ctx?.historyWork.close(), ctx?.inboxServer.close(), ctx?.mcpListeners.close(), ctx?.deviceServer.close(), ctx?.nativeCaptureRuntime?.close(), ctx?.nativeMeetingRuntime?.close(), ctx?.nativeSpeech?.close(), ctx?.localSpeech?.close(), ctx?.taskLifecycle?.close(), ctx?.funnel.stop()]);
  // Only the port of a public address makes it wait for longer: the next program there would get what agents send.
  const late = () => { if (!ctx?.inboxServer.mustStay) exitDaemon(1); clearTimeout(deadline); deadline = setTimeout(late, 200); };
  let deadline = setTimeout(late, 3000);
  deadline.unref();
  server.close(async () => {
    try {
      await Promise.all([stopped, installerStopped, googleStopped, passwordsStopped]);
      // A request that has ended since then can have asked for a new token, and the old one is used up.
      await ctx?.mcpServers.close();
      ctx?.db.close();
      clearTimeout(deadline);
      // Another code than 0 leaves the marker of the run, and the next start tells what was cut off.
      exitDaemon(cutOff ? 1 : 0);
    } catch {
      // An uncertain shutdown must not release the lease before exit.
      late();
    }
  });
  server.closeIdleConnections();
}
function appGone() {
  if (!stopping) cutOff = true;
  shutdown();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

try {
  managed = await readManagedLaunch(appGone, shutdown);
  // The app proves this server first and then sends its request over the same connection. If one long step comes in between, Node would close the
  // connection after its usual 5 seconds without reading what has arrived. So it stays for longer than the proof counts and the app waits, a minute.
  // `headersTimeout` can stay below it, because Node counts that from the first byte of a request.
  if (managed) server.keepAliveTimeout = 65_000;
  const progress = managed && managedProgress(managed.digest);
  const calledOff = managed && process.env.SOLUM_CANCEL_RESTORE;
  delete process.env.SOLUM_CANCEL_RESTORE;
  const speechHint=managed?process.env.SOLUM_SPEECH_HELPER:undefined;
  delete process.env.SOLUM_SPEECH_HELPER;
  const speechHelper=installedSpeechHelper(speechHint);
  // The same program also asks Apple's model.
  useAppleModel(speechHelper);
  // The program of the app itself, which can ask macOS for Calendar and Reminders. No other program is started with these words.
  const macProgram = managed && path.isAbsolute(process.env.SOLUM_APPLE_CALENDAR ?? "") ? process.env.SOLUM_APPLE_CALENDAR : undefined;
  delete process.env.SOLUM_APPLE_CALENDAR;
  const captureHint=managed?process.env.SOLUM_CAPTURE_HELPER:undefined;
  delete process.env.SOLUM_CAPTURE_HELPER;
  const captureHelper=installedCaptureHelper(captureHint),meetingHelper=installedMeetingHelper(captureHint);
  // Expand known version-manager folders only for authenticated managed launch.
  // The app gives a short PATH, without what a version manager such as nvm adds in a terminal. Models, tools and `forest` are searched there.
  if (managed) process.env.PATH = withProgramFolders(process.env.PATH, os.homedir());
  if (stopping) exitDaemon(1);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!stopping) release = await acquireDaemonWorkspace(workspace, progress && { ms: 10_000, waiting: () => progress({ step: "lock" }), stopped: () => stopping });
  if (release) errors = keepErrors(workspace, () => !ctx || ctx.recoveryOnly || !isIncognito(ctx.db));
  if (!stopping && calledOff) {
    progress!({ step: "open", quiet: REMOVING });
    await callOffRestore(workspace, calledOff);
  }
  if (!stopping) ctx = await createSolumContext({ port, finishRestore: true, deferUntilOnboarding: !!managed, progress, ...(macProgram && { mac: { program: macProgram } }) });
  if (ctx) ctx.holdsWorkspace = true;
  if (ctx && !ctx.recoveryOnly) ctx.updates.own();
  if (ctx) stopAiInstaller = bindAiInstallerShutdown(ctx);
  if (!stopping && ctx) {
    server.off("request", starting);
    if(!ctx.recoveryOnly){
      const owner=ctx;
      if(speechHelper){
        owner.repriseImport.readFramesWith(movieFrameReader(speechHelper));
        owner.fileReading.readWith(new FileHelper(speechHelper));
      }
      // Without the helper of the Mac app, whisper.cpp can do it when somebody has installed that and said yes to it. This look only reads files. It is also there when solumd runs from its source.
      const helper=speechHelper??(owner.localSpeech=new LocalSpeech(owner.db));
      owner.nativeSpeech=new NativeSpeechService(owner.db,new DaemonSpeechOwner(owner.db,helper,()=>!stopping&&ctx===owner&&(!managed||managedSetupReady(owner.db))));
      void owner.localSpeech?.look().catch(()=>{});
    }
    if(managed&&!ctx.recoveryOnly&&captureHelper){
      const owner=ctx,start=startCaptureHelper(captureHelper);
      owner.nativeCaptureRuntime?.attach(authorized=>new NativeCaptureOwner(owner.db,start,question=>!stopping&&ctx===owner&&managedSetupReady(owner.db)&&authorized(question)));
    }
    if(managed&&!ctx.recoveryOnly&&meetingHelper){
      const owner=ctx,listen=startMeetingHelper(meetingHelper);
      owner.nativeMeetingRuntime?.attach(()=>new NativeMeetingOwner(()=>{if(stopping||ctx!==owner||!managedSetupReady(owner.db))throw new Error("Not now");return listen();}));
    }
    // With the lock of the workspace held and before any route of a Task answers. A program without the lock never does this.
    if(managed&&!ctx.recoveryOnly)(ctx.taskLifecycle=new TaskLifecycle(ctx.db,undefined,{chats:()=>ctx?chatsNow(ctx):[]})).settleCutOff();
    createSolumServer(ctx, server, managed?.verifyHttpToken);
    const { db } = ctx;
    if (process.platform === "win32") void lookAtRights(db).then(() => {
      if (db.rights === "shared") console.warn(`Other accounts on this computer may be able to read ${db.dbPath}, because its folder is open to them.`);
    }, () => {});
    // The listener was bound before the context. A production port is fixed;
    // do not announce readiness until the actual context and handler exist.
    // A workspace that waits for the owner's recovery choice has no scheduler, channel, chat queue or inbox server to start.
    if (!ctx.recoveryOnly) {
      const live=ctx;
      // First, and not waited for: a disk that does not answer holds up no start, and what was paused when Solum ended still is.
      stopDiskSpace=startDiskSpace(live.disk,()=>{new Recordings(live.db).endOnLastRoom();});
      if(managed)live.chatQueue.holdLegacyForCanonicalHome();
      const start=async(signal?:AbortSignal)=>{
        if(managed){
          if(signal?.aborted||!managedSetupReady(live.db))return;
          await live.activateStartupForest?.();
          if(signal?.aborted||!managedSetupReady(live.db))return;
        }
        stopScheduler=startScheduler(live.scheduler,async()=>{
          if(managed&&!managedSetupReady(live.db))return null;
          await live.db.scrubbing;
          await live.followSettings();
          return live.memoryHub.unavailableDir()?null:live.memoryHub;
        });
        void live.followSettings().then(()=>live.historyWork.recall()).catch((error:Error)=>console.error(error.message));
        stopChannels=startChannels(live.channels,{mayRun:()=>!managed||managedSetupReady(live.db)});
        stopCalendars=startCalendars(live.calendars);
        stopLimitWatch=startLimitWatch(live.db,{mayRun:()=>!managed||managedSetupReady(live.db)});
        stopModelLooks=startModelLooks(live);
        stopUpdates=live.updates.start();
        stopIndexing=startIndexing(live.db,()=>{new RecordSearch(live.db);});
        live.keepAwake=new KeepAwake(()=>getSettings(live.db).general.awakeForTasks&&live.taskLifecycle?.works()===true).start();
        if(!managed)stopChatQueue=startChatQueue(live.chatQueue);
        resumeHome(live);
        // It does something only in a workspace whose user has said yes to a folder. While this build does not offer sync, there is no timer.
        if(DEVICE_SYNC)stopSync=startSync(live.sync);
        // The inbox opens again only as the user has opened it by a press, and with it the address of Tailscale Funnel that they said yes to.
        // The door for devices comes second, so it cannot take a port that a public address of the inbox still leads to.
        const inboxStarted=live.inboxServer.start().catch((error:Error)=>console.error(error));
        void inboxStarted.then(()=>live.inboxServer.status().open?live.funnel.resume():undefined).catch((error:Error)=>console.error(error));
        void inboxStarted.then(()=>live.deviceServer.start());
      };
      if(managed)stopSetupWatch=afterManagedSetup(()=>managedSetupReady(live.db),start);
      else await start();
    }
    server.on("error", (error) => {
      console.error(`Solum daemon error: ${error.message}`);
      shutdown();
    });
    ready = true;
    if (managed) announceManagedReady(managed.digest, ctx.port);
    console.log(`Solum daemon listening on http://127.0.0.1:${ctx.port}`);
  } else {
    ready = true;
    shutdown();
  }
} catch (error) {
  clearTimeout(startupDeadline);
  errors?.fatal(error);
  console.error(`Solum daemon could not start: ${(error as Error).message}`);
  ctx?.closing?.abort();
  let installerDeadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.all([
      Promise.race([stopAiInstaller(), new Promise<void>(resolve => { installerDeadline = setTimeout(resolve, 2000); })]),
      ctx && !ctx.recoveryOnly ? Promise.race([closeGoogleConnections(ctx.db), new Promise<void>(resolve => setTimeout(resolve, 1000))]) : Promise.resolve(),
    ]);
  } catch { /* The daemon exits with failure; close already stopped its owned installer. */ }
  finally { clearTimeout(installerDeadline); }
  ctx?.db.close();
  if (server.listening) {
    server.close();
    server.closeAllConnections();
  }
  exitDaemon(1);
}
