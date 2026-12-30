import { join } from "node:path";
import type { SolumText } from "../texts.js";
import type { AccountProgram } from "./accountIds.js";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
/** Words of a program for the user to read. */
const words = (value: unknown) => typeof value === "string" && value.trim() && value.length <= 200 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) ? value.trim() : undefined;

/** Only what the program itself says of the account. It is shown and never written down. */
export interface AccountWho { email?: string; organization?: string; plan?: string }
export interface AccountSaid {
  /** Null when the program gave no clear answer. */
  signedIn: boolean | null;
  who?: AccountWho;
  /** What tells one account from another. Missing when the program does not say. */
  mark?: unknown[];
  /** The folder that it says it uses. */
  folder?: string;
  /** False for a sign-in that its maker does not keep by folder. */
  apart?: boolean;
}

/** All that Solum has to know of a program to keep several logins of it. What each line goes by is in docs/research/ai-accounts.md. */
export interface AccountProgramInfo {
  product: string;
  /** Whether Solum sends messages to it. Without that, no account of it can be chosen to answer. */
  asked: boolean;
  /** The variables that lead it into the folder of the account. */
  folder: (home: string) => NodeJS.ProcessEnv;
  /** Before the command, for each start. */
  args: readonly string[];
  /** What would let it answer with something else than what is signed in in its folder: keys, tokens and other services. */
  others: RegExp;
  /** How a network of a company is reached says nothing about an account. */
  network?: RegExp;
  signIn: readonly string[];
  signOut: readonly string[];
  status: readonly string[];
  /** It takes an unknown word for a message to its model. So its commands are used only where its own `--help` lists them. */
  listed?: boolean;
  /** It has to name the folder that it uses, or its account is not used. */
  namesFolder?: boolean;
  /** `more` asks its app server who is signed in. */
  read: (ended: { code: number | null; stdout: string }, more: () => Promise<unknown>) => AccountSaid | Promise<AccountSaid>;
}

/**
 * What `claude auth status` says. `apart` tells whether the login is one that Claude Code keeps by folder: its documentation says so of
 * a login with claude.ai and of an API key, and of nothing else.
 */
export function readClaudeStatus(stdout: string, code: number | null): AccountSaid {
  let said: Json = {};
  try { said = object(JSON.parse(stdout)); } catch { /* An older version, which has only its exit code. */ }
  const signedIn = typeof said.loggedIn === "boolean" ? said.loggedIn : code === 0 ? true : code === 1 ? false : null;
  const email = words(said.email), organization = words(said.orgName), plan = words(said.subscriptionType), id = words(said.orgId);
  return {
    signedIn, apart: said.authMethod === "claude.ai" || said.authMethod === "api_key", ...(typeof said.configDirectory === "string" && { folder: said.configDirectory }),
    ...(signedIn && { who: { ...(email && { email }), ...(organization && { organization }), ...(plan && { plan }) } }),
    ...(signedIn && (email || id) && { mark: ["claude", said.authMethod, email, id, plan] }),
  };
}

/** `account/read` of the app server of Codex. Null for nobody. Undefined when this version does not say. */
export function readCodexAccount(value: unknown): { who: AccountWho; mark?: unknown[] } | null | undefined {
  const { account, userId } = object(value);
  if (account === null) return null;
  const { type, email, planType, workspaceName } = object(account);
  if (typeof type !== "string") return undefined;
  const mail = words(email), organization = words(workspaceName), plan = words(planType), user = words(userId) ?? mail;
  return { who: { ...(mail && { email: mail }), ...(organization && { organization }), ...(plan && { plan }) }, ...(user && { mark: ["codex", type, user, organization, plan] }) };
}

/** `grok models` begins with a sentence about the login, and ends with 0 in any case. It names the site and never the account. */
export const readGrokModels = (stdout: string): AccountSaid => ({ signedIn: /^You are logged in with /m.test(stdout) ? true : /^You are not authenticated/m.test(stdout) ? false : null });

export const ACCOUNT_KINDS: Record<AccountProgram, AccountProgramInfo> = {
  claude: {
    product: "Claude Code", asked: true, args: [],
    // The second one is where Claude Code looks for a sign-in of the Console that it keeps outside of the first.
    folder: (home) => ({ CLAUDE_CONFIG_DIR: home, ANTHROPIC_CONFIG_DIR: join(home, "anthropic") }),
    others: /^(?:ANTHROPIC_|CLAUDE|AWS_BEARER_TOKEN_BEDROCK$)/i, network: /^(?:CLAUDE_CODE_CLIENT_(?:CERT|KEY|KEY_PASSPHRASE)|CLAUDE_CODE_CERT_STORE)$/i,
    signIn: ["auth", "login"], signOut: ["auth", "logout"], status: ["auth", "status"], namesFolder: true,
    read: ({ stdout, code }) => readClaudeStatus(stdout, code),
  },
  codex: {
    product: "Codex", asked: true,
    folder: (home) => ({ CODEX_HOME: home }),
    // By its own words this store is a file in that folder. For the keychain it promises nothing of the kind.
    args: ["-c", 'cli_auth_credentials_store="file"'],
    others: /^(?:CODEX_|OPENAI_)/i, network: /^CODEX_CA_CERTIFICATE$/i,
    signIn: ["login"], signOut: ["logout"], status: ["login", "status"],
    async read({ code }, more) {
      const signedIn = code === 0 ? true : code === 1 ? false : null, account = signedIn ? readCodexAccount(await more()) : undefined;
      return account === null ? { signedIn: false } : { signedIn, ...account };
    },
  },
  grok: {
    product: "Grok CLI", asked: false, args: [],
    folder: (home) => ({ GROK_HOME: home, GROK_MEMORY: "0", GROK_DISABLE_AUTOUPDATER: "1" }),
    // GROK_AUTH and GROK_AUTH_PATH would win over the folder.
    others: /^(?:GROK_|XAI_)/i,
    signIn: ["login"], signOut: ["logout"], status: ["models"], listed: true,
    read: ({ stdout }) => readGrokModels(stdout),
  },
};

/** Programs that Solum starts or shows and for which it keeps no accounts, with the reason for the user. */
export const ONE_LOGIN: Record<string, { product: string; why: SolumText }> = {
  agy: { product: "Antigravity CLI", why: { key: "{product} keeps one login for the whole computer and describes no way to add a second one, so Solum uses that one.", params: { product: "Antigravity CLI" } } },
  opencode: { product: "OpenCode", why: { key: "Solum asks {product} only for its free models and without any login, so there is no account to choose.", params: { product: "OpenCode" } } },
  "cursor-agent": { product: "Cursor CLI", why: { key: "It is not known whether {product} can keep two logins apart, and Solum sends nothing to it yet.", params: { product: "Cursor CLI" } } },
};
