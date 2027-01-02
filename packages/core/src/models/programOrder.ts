import type { ModelProviderInfo, SolumSettings } from "../types.js";
import { programIn, withoutAccount } from "./accountIds.js";
import { needsNoAccount } from "./modelsHere.js";
import { PROGRAMS } from "./programNames.js";

// Whom Solum may choose. The desktop app imports this file too, so nothing here may need Node at run time.

/** What can be connected: the programs, and "ollama" for the models on this computer. */
const CONNECTABLE: readonly string[] = [...PROGRAMS, "ollama"];

/** What is there to be asked. One that is known to be signed out is not. */
export function connectedPrograms(models: readonly Pick<ModelProviderInfo, "id" | "kind" | "available" | "command" | "signedIn">[]): string[] {
  const there = new Set(models.filter(({ available, signedIn }) => available && signedIn !== false)
    .map(({ id, kind, command }) => kind === "cli" ? programIn(id) : kind === "local" ? command : undefined));
  return CONNECTABLE.filter((program) => there.has(program));
}

/**
 * Whom Quota and the choice for workers and jobs may ask: the connected programs as the user has put them in order, then every other
 * one that is connected, and the models on this computer last. Nobody that the user has switched off. What costs extra, such as a
 * model with a key of the user, is in it only where the user has named it.
 */
export function programOrder({ providerPriority, providersOff }: Pick<SolumSettings["models"], "providerPriority" | "providersOff">, connected = CONNECTABLE): string[] {
  const isMissing = (name: string) => CONNECTABLE.includes(name) && !connected.includes(name);
  const order = [...providerPriority.filter((id) => !isMissing(withoutAccount(id))), ...connected.filter((program) => !providerPriority.some((id) => programIn(id) === program))]
    // Solum Local answers nothing.
    .filter((id) => id !== "solum-local" && !providersOff.includes(programIn(id)));
  return [...order.filter((id) => !needsNoAccount(id)), ...order.filter(needsNoAccount)];
}
