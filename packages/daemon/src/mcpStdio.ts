#!/usr/bin/env node
import { createInterface } from "node:readline";
import { createSolumContext } from "./app.js";
import { handleMcpRequest, mcpParseError } from "./mcp.js";

// stdout carries protocol messages only; diagnostics go to stderr.
const ctx = await createSolumContext(), caller = {};
process.stdout.on("error", () => process.exit(0));

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let response: unknown;
  try {
    const body: unknown = JSON.parse(line);
    response = await handleMcpRequest(body, ctx, "stdio", undefined, caller);
  } catch {
    response = mcpParseError();
  }
  if (response !== undefined) process.stdout.write(JSON.stringify(response) + "\n");
}

ctx.db.close();
