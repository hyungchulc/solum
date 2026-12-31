import { dirname, win32 } from "node:path";
import { type InboxAgent, type InboxKind } from "../adapters/agentInbox.js";
import { inboxSight } from "../adapters/agentServices.js";
import { checkSignIn, detectAvailableModels, findExecutable, type SignInCheck } from "../models/providers.js";
import { askedProgram } from "../models/programs.js";
import type { CallOptions } from "../models/providers.js";
import { isWindowsScript } from "../models/commandFiles.js";
import { canInstall, INSTALLERS, isInstallable, programFolder, type Installer } from "./install.js";
import { takeNewFolders } from "./windowsPath.js";

export interface OnboardingCli {
  id: string;
  name: string;
  command: string;
  installed: boolean;
  /** Solum can ask this command for chat. */
  runnable: boolean;
  /** Null when the command was not asked, or gave no clear answer. */
  signedIn: boolean | null;
  note: string;
  /** With `signIn`, Solum can start its sign-in. With `from`, it can also fetch it, from that site. Otherwise `page` says how to get it. `unasked` is one that Solum sends nothing to yet. `elsewhere` is one that is here, but not from Solum or the maker's own installer. `script` is one that npm has put there on Windows, which Solum cannot start yet, so the way on is the program itself: with `from` Solum fetches it, otherwise `page` says how. */
  install?: { product: string; maker: string; page: string; from?: string; elsewhere?: boolean; script?: boolean; signIn?: boolean; unasked?: boolean };
  compatibility?:import("../types.js").GrokCompatibility;
  compatibilityNote?:string;
}

export interface OnboardingOllama {
  installed: boolean;
  running: boolean;
  modelCount: number;
  note: string;
}

export interface OnboardingAgent {
  id: "grok-bot" | "pickle" | "muse" | "dots" | "other";
  name: string;
  /** Whether Solum can take a connection for this agent in this version. */
  available: boolean;
  /** An inbox place exists for this agent. That alone is not a connection. */
  configured: boolean;
  /** The agent has an active token and recently checked in; not a live session. */
  connected: boolean;
  /** An authenticated check-in was seen before, but it is stale or the inbox is closed. */
  previouslySeen?: boolean;
  status?: ReturnType<typeof inboxSight>["status"];
}

export interface OnboardingConnections {
  clis: OnboardingCli[];
  ollama: OnboardingOllama;
  agents: OnboardingAgent[];
  inboxOpen: boolean;
  /** True only after an explicit sign-in check. */
  signInChecked: boolean;
}

/** What Setup says about one of them. On Windows Solum looks only at the signatures of the ones that it can fetch, so every other one is from elsewhere. */
export function installFrom(id: keyof typeof INSTALLERS, found: string | undefined, computer: Parameters<typeof canInstall>[1] & { home?: string } = {}): NonNullable<OnboardingCli["install"]> {
  const { product, maker, page, release, signIn, unasked }: Installer = INSTALLERS[id], { platform = process.platform, home } = computer, windows = platform === "win32";
  // Windows takes C:\Users and c:\users for the same folder.
  const own = !!found && (windows ? !!release?.windows && win32.dirname(found).toLowerCase() === win32.normalize(programFolder(home)).toLowerCase() : dirname(found) === programFolder(home));
  return {
    product, maker, page, ...(signIn && { signIn: true }), ...(unasked && { unasked }), ...(found && !own && { elsewhere: true }),
    ...(found && signIn && isWindowsScript(found, platform) && { script: true }), ...(release && canInstall(id, computer) && { from: new URL(release.url).hostname }),
  };
}

type InboxSight = Pick<InboxAgent, "kind" | "token" | "lastSeenAt">&Partial<Pick<InboxAgent,"tokenMadeAt">>;

/**
 * Looks for official CLIs and cloud agents. Sign-in is asked only when `checkSignIn` is set, and only with each command's own status.
 * Solum never reads a CLI token, never starts a login of its own, and never calls a provider API.
 */
export async function detectOnboardingConnections({
  inboxOpen, inboxAgents = [], checkSignIn: askSignIn = false, signal,
}: {
  inboxOpen: boolean;
  inboxAgents?: readonly InboxSight[];
  /** Ask each installed runnable CLI whether it is signed in. Off unless the user asked. */
  checkSignIn?: boolean;
} & CallOptions): Promise<OnboardingConnections> {
  // Setup shows first what it knows already, and then looks anew, as with "Check again".
  if (askSignIn) await takeNewFolders({ signal });
  // Two makers have a command of this name, so setup asks it for its version before it names it.
  const agent = askSignIn ? await findExecutable("cursor-agent") : undefined;
  if (agent) await askedProgram("cursor-agent", agent);
  const models = await detectAvailableModels({ includeOllama: askSignIn });
  const clis = await Promise.all(models.filter((model) => model.kind === "cli").map(async (model): Promise<OnboardingCli> => {
    const installed = model.installed??model.note !== "Command unavailable on PATH.";
    let signedIn: boolean | null = null;
    let note = model.note,runnable=model.available,compatibility=model.compatibility,compatibilityNote=model.compatibility?model.note:undefined;
    if (askSignIn && installed && (model.available||model.id==="grok")) {
      const auth: SignInCheck | null = await checkSignIn(model.id, { signal }).catch(() => null);
      if (auth) {
        signedIn = auth.signedIn;
        note = auth.note;
        if(model.id==="grok"){compatibility=auth.compatibility??"unknown";compatibilityNote=auth.compatibilityNote??model.note;runnable=false;}
      }
    }
    return {
      id: model.id, name: model.name, command: model.command ?? model.id,
      installed, runnable, signedIn, note, ...(isInstallable(model.id) && { install: installFrom(model.id, installed ? await findExecutable(model.id) : undefined) }),...(compatibility&&{compatibility}),...(compatibilityNote&&{compatibilityNote}),
    };
  }));
  const ollamaModels = models.filter((model) => model.command === "ollama");
  const ollamaInstalled = (await findExecutable("ollama")) !== undefined;
  const ollamaEntry = models.find((model) => model.id === "ollama");
  // detectAvailableModels keeps id "ollama" only when the command is missing, not running, or running with no model.
  const running = askSignIn && ollamaInstalled && ollamaEntry?.note !== "Installed but not running. Open Ollama to use its models.";
  const ollama: OnboardingOllama = {
    installed: ollamaInstalled,
    running,
    modelCount: ollamaModels.filter((model) => model.available).length,
    note: !ollamaInstalled ? "Command unavailable on PATH."
      : !askSignIn ? "Installed. Running state has not been checked." : ollamaEntry?.note ?? "Runs on this computer.",
  };
  const sight=(kind:InboxKind)=>inboxSight(kind,inboxAgents,inboxOpen);
  return {
    clis,
    ollama,
    agents: [
      { id: "grok-bot", name: "Grok Bot", available: false, configured: false, connected: false },
      { id: "pickle", name: "Pickle", available: true, ...sight("pickle") },
      { id: "muse", name: "Muse", available: true, ...sight("muse") },
      { id: "dots", name: "Dots", available: false, configured: false, connected: false },
      { id: "other", name: "Custom HTTPS / MCP", available: true, ...sight("other") },
    ],
    inboxOpen,
    signInChecked: askSignIn,
  };
}
