import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPLE_MODEL, APPLE_NOTES, type ModelProviderInfo } from "@solum/core";
import { expect, it, vi } from "vitest";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { displayModels } from "./displayModels.js";

it("limits inconclusive system checks to two misses and immediately honors a disabled model", async () => {
  const scope = {};
  const ready: ModelProviderInfo = { id: APPLE_MODEL, name: "Apple", kind: "local", available: true, note: APPLE_NOTES.ready };
  const missed = { ...ready, available: false, note: APPLE_NOTES.unknown };
  const disabled = { ...missed, note: APPLE_NOTES.switchedOff };
  await displayModels(scope, [ready]);
  expect(await displayModels({}, [missed])).toEqual([missed]);
  expect(await displayModels(scope, [missed])).toEqual([ready]);
  expect(await displayModels(scope, [missed])).toEqual([ready]);
  expect(await displayModels(scope, [missed])).toEqual([missed]);
  await displayModels(scope, [ready]);
  expect(await displayModels(scope, [disabled])).toEqual([disabled]);
  expect(await displayModels(scope, [missed])).toEqual([missed]);
});

it("retains local model names across a timeout only for the same executable, endpoint and workspace", async () => {
  const folder = mkdtempSync(join(tmpdir(), "solum-display-"));
  const scope = {};
  const ready: ModelProviderInfo = { id: "ollama/small", command: "ollama", name: "Small", kind: "local", available: true, note: "Runs on this computer." };
  const missed = { ...ready, id: "ollama", available: false, note: "Installed but not running. Open Ollama to use its models." };
  const empty = { ...missed, note: "Running, but no model is downloaded yet." };
  try {
    vi.stubEnv("HOME",folder);vi.stubEnv("USERPROFILE",folder);vi.stubEnv("PATH",folder);
    vi.stubEnv("OLLAMA_HOST","127.0.0.1:1");
    runnable(join(folder,"ollama"),`#!${process.execPath}\nprocess.exit(1)`);
    await displayModels(scope, [ready]);
    expect(await displayModels({}, [missed])).toEqual([missed]);
    expect(await displayModels(scope, [missed])).toEqual([ready]);
    expect(await displayModels(scope, [empty])).toEqual([empty]);
    expect(await displayModels(scope, [missed])).toEqual([missed]);
    await displayModels(scope, [ready]);
    vi.stubEnv("OLLAMA_HOST","127.0.0.1:2");
    expect(await displayModels(scope, [missed])).toEqual([missed]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive:true, force:true, maxRetries:10 });
  }
});
