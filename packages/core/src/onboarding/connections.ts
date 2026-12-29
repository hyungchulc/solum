import { INBOX_KINDS, type InboxKind } from "../adapters/agentInbox.js";
import { checkSignIn, detectAvailableModels, findExecutable, type SignInCheck } from "../models/providers.js";
import type { CallOptions } from "../models/providers.js";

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
}

export interface OnboardingOllama {
  installed: boolean;
  running: boolean;
  modelCount: number;
  note: string;
}

export interface OnboardingAgent {
  id: "grok-bot" | "pickle" | "muse" | "dots";
  name: string;
  /** Whether Solum can take a connection for this agent in this version. */
  available: boolean;
  connected: boolean;
}

export interface OnboardingConnections {
  clis: OnboardingCli[];
  ollama: OnboardingOllama;
  agents: OnboardingAgent[];
  inboxOpen: boolean;
  mcpUrl: string;
}

/**
 * Looks for official CLIs and cloud agents, and asks an installed CLI whether it is signed in with its own status command.
 * Solum never reads a CLI token, never starts a login of its own, and never calls a provider API.
 */
export async function detectOnboardingConnections({
  mcpUrl, inboxOpen, inboxKinds = [], signal,
}: {
  mcpUrl: string;
  inboxOpen: boolean;
  inboxKinds?: readonly InboxKind[];
} & CallOptions): Promise<OnboardingConnections> {
  const models = await detectAvailableModels();
  const clis = await Promise.all(models.filter((model) => model.kind === "cli").map(async (model): Promise<OnboardingCli> => {
    const installed = model.note !== "Command unavailable on PATH.";
    let signedIn: boolean | null = null;
    let note = model.note;
    if (installed && model.available) {
      const auth: SignInCheck | null = await checkSignIn(model.id, { signal }).catch(() => null);
      if (auth) {
        signedIn = auth.signedIn;
        note = auth.note;
      }
    }
    return {
      id: model.id, name: model.name, command: model.command ?? model.id,
      installed, runnable: model.available, signedIn, note,
    };
  }));
  const ollamaModels = models.filter((model) => model.command === "ollama");
  const ollamaInstalled = (await findExecutable("ollama")) !== undefined;
  const ollamaEntry = models.find((model) => model.id === "ollama");
  // detectAvailableModels keeps id "ollama" only when the command is missing, not running, or running with no model.
  const running = ollamaInstalled && ollamaEntry?.note !== "Installed but not running. Open Ollama to use its models.";
  const ollama: OnboardingOllama = {
    installed: ollamaInstalled,
    running,
    modelCount: ollamaModels.filter((model) => model.available).length,
    note: !ollamaInstalled ? "Command unavailable on PATH."
      : ollamaEntry?.note ?? "Runs on this computer.",
  };
  const present = new Set(inboxKinds.filter((kind) => (INBOX_KINDS as readonly string[]).includes(kind)));
  return {
    clis,
    ollama,
    agents: [
      { id: "grok-bot", name: "Grok Bot", available: true, connected: false },
      { id: "pickle", name: "Pickle", available: true, connected: present.has("pickle") },
      { id: "muse", name: "Muse", available: true, connected: present.has("muse") },
      { id: "dots", name: "Dots", available: false, connected: false },
    ],
    inboxOpen,
    mcpUrl,
  };
}
