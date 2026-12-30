import { clearUnfinishedFiles, tidyChatFiles } from "@solum/core";
import type { SolumContext } from "./app.js";

const DAY_MS = 86_400_000;

/** Removes what nothing needs any more from the folders of the workspace: at the start, and once a day while solumd runs. */
export async function keepFilesTidy({ db, closing }: Pick<SolumContext, "db" | "closing">): Promise<void> {
  const tidy = async () => {
    if (closing?.signal.aborted || !db.sqlite.isOpen) return;
    try {
      tidyChatFiles(db);
      await clearUnfinishedFiles(db);
    } catch (error) {
      console.error(`Files that nothing needs any more could not be removed yet: ${(error as Error).message}`);
    }
  };
  const timer = setInterval(() => void tidy(), DAY_MS);
  timer.unref();
  closing?.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  await tidy();
}
