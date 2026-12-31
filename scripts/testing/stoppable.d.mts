import type { ChildProcess } from "node:child_process";

export declare const stoppable: { args: string[]; stdio: "ipc"[] };
export declare function signal(child: ChildProcess, name: NodeJS.Signals): void;
export declare const surroundings: Record<string, string>;
