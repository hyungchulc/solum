/** Programs whose makers document that each folder of settings has a sign-in of its own. How each works is in accountPrograms.ts. */
export const ACCOUNT_PROGRAMS = ["claude", "codex", "grok"] as const;
export type AccountProgram = (typeof ACCOUNT_PROGRAMS)[number];
export const isAccountProgram = (id: string): id is AccountProgram => (ACCOUNT_PROGRAMS as readonly string[]).includes(id);

/** The login that the program has on this computer anyway, next to those that were added in Solum. */
export const OWN_LOGIN = "login";

const NAMES = ACCOUNT_PROGRAMS.join("|"), ID = new RegExp(`^(${NAMES})@(login|[0-9a-f]{8})(/.*)?$`), FOLDER = new RegExp(`^(${NAMES})-([0-9a-f]{8})$`);

/** The id of the account that a folder of this name belongs to. */
export function accountOfFolder(name: string): string | undefined {
  const [, program, key] = FOLDER.exec(name) ?? [];
  return program && `${program}@${key}`;
}

/**
 * "claude" is the account that the user has chosen for Claude, whichever that is. "claude@1a2b3c4d" is one certain account, and
 * "claude@login" the login of this computer. A model can stand behind each: "claude@1a2b3c4d/opus".
 */
export function accountIn(id: string): { program: AccountProgram; account: string; model: string } | undefined {
  const [, program, account, model = ""] = ID.exec(id) ?? [];
  return program && account ? { program: program as AccountProgram, account, model } : undefined;
}

/** The same model without saying which account answers. */
export function withoutAccount(id: string): string {
  const found = accountIn(id);
  return found ? found.program + found.model : id;
}

/** "claude", "claude@1a2b3c4d" and "claude/opus" are all of one program. */
export const programIn = (id: string): string => withoutAccount(id).split("/", 1)[0]!;

/** The rows of the models that stand for one account, and not for a model that can be picked. */
export interface AccountRow {
  program: AccountProgram;
  account: string;
  /** As the user has called it. Missing for the login of this computer. */
  name?: string;
}

/**
 * When the account of a program last turned out to be another one, or signed out. What the program had reported before that is about
 * somebody else. It is bound here, so that the logs, which the window also has types and names from, need no file of this computer.
 */
let changed: (ledger: string) => string | undefined = () => undefined;
export const accountChangedAt = (ledger: string): string => changed(ledger) ?? "";
export const bindAccountChanges = (read: typeof changed): void => { changed = read; };
