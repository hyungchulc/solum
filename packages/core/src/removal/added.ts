import { createHash } from "node:crypto";
import type { AgentEntries } from "../extensions/agentEntries.js";
import type { AddedEntry, Extensions, TakenEntry } from "../extensions/extensions.js";
import type { Skills } from "../extensions/skills.js";
import { told } from "../texts.js";

export interface AddedList {
  entries: AddedEntry[];
  /** Stands for exactly these, and for the files and folders as they are now. */
  digest: string;
}

/** What Solum has put into the settings of other programs, to be taken out with one yes. Its own data is not touched. */
export class AddedEntries {
  /** One at a time, so that a second window with the same list gets to know that it is an old one. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly extensions: Extensions, private readonly skills: Skills, private readonly agents: AgentEntries) {}

  async list(): Promise<AddedList> {
    const { entries, digest } = await this.look();
    return { entries, digest };
  }

  /** Exactly what goes in the list with this digest, or nothing. `allow` hears what that is, and can refuse it. */
  takeOut(digest: string, allow: (going: AddedEntry[]) => void): Promise<TakenEntry[]> {
    const run = this.last.then(async () => {
      const now = await this.look(), going = now.entries.filter(({ goes }) => goes);
      if (now.digest !== digest) throw told(Error, "Stale list: what Solum has added to other programs, or a file of theirs, has changed since you looked. So nothing was taken out now. Look at the list again.");
      if (!going.length) throw told(TypeError, "There is nothing here that Solum can take out.");
      allow(going);
      return [...await this.extensions.takeOut(now.servers), ...await this.skills.takeOut(now.skills), ...await this.agents.takeOut(now.agents)];
    });
    this.last = run.catch(() => {});
    return run;
  }

  private async look() {
    const servers = await this.extensions.added(), skills = await this.skills.added(), agents = await this.agents.added(), all = [...servers, ...skills, ...agents];
    return { servers, skills, agents, entries: all.map(({ entry }) => entry), digest: createHash("sha256").update(JSON.stringify(all)).digest("hex") };
  }
}
