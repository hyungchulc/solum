/**
 * Stand-ins for `claude` and `codex`. Who is signed in is in a file of the folder that they are told to use, as `who.json`, and every
 * start is written down in `starts.jsonl` with its folder and every variable of its maker, since one could carry another login.
 */
export declare function installPrograms(dir: string): void;
