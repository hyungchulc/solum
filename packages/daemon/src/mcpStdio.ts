#!/usr/bin/env node
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import { vaultFor } from "@solum/core";
import { createSolumContext } from "./app.js";
import { handleMcpRequest, mcpParseError } from "./mcp.js";

// stdout carries protocol messages only; diagnostics go to stderr.
const workspaceDir = path.resolve(process.env.SOLUM_WORKSPACE_DIR || path.join(os.homedir(), ".solum"));
if (vaultFor(workspaceDir).needsUnlock()) {
  // Opening it here would make a new empty database next to the sealed one.
  console.error("The Solum vault is locked. Unlock it in Solum with its passphrase before an agent connects.");
  process.exit(1);
}
const ctx = await createSolumContext();
process.stdout.on("error", () => process.exit(0));

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let response: unknown;
  try {
    const body: unknown = JSON.parse(line);
    response = await handleMcpRequest(body, ctx, "stdio");
  } catch {
    response = mcpParseError();
  }
  if (response !== undefined) process.stdout.write(JSON.stringify(response) + "\n");
}

ctx.db.close();
