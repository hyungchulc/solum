import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askModel, MODEL_IMAGE_LIMITS, ollamaPictureSupport, type ModelImage } from "./providers.js";

/** A tiny JPEG, as the app cuts out of a marked part. */
const picture: ModelImage = { mimeType: "image/jpeg", dataBase64: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("INVENTED-PICTURE")]).toString("base64") };

beforeEach(() => {
  vi.stubEnv("PATH", "/nonexistent-solum-test-path");
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
});
afterEach(() => vi.unstubAllEnvs());

async function withOllama({ vision, tags = [{ name: "seer:1b", model: "seer:1b" }] }: { vision: boolean; tags?: object[] }, work: (seen: { path: string; body: any }[]) => Promise<void>) {
  const seen: { path: string; body: any }[] = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    seen.push({ path: req.url!, body });
    if (req.url === "/api/tags") return res.writeHead(200).end(JSON.stringify({ models: tags }));
    if (req.url === "/api/show") return res.writeHead(200).end(JSON.stringify({ capabilities: vision ? ["completion", "vision"] : ["completion"] }));
    if (req.url === "/api/chat") return res.writeHead(200).end(JSON.stringify({ message: { role: "assistant", content: "Invented answer" }, prompt_eval_count: 1, eval_count: 1 }));
    res.writeHead(404).end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    await work(seen);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("pictures to a model that positively sees pictures", () => {
  it("reads vision and locality from Ollama's own metadata only", async () => {
    await withOllama({ vision: true }, async (seen) => {
      expect(await ollamaPictureSupport("seer:1b")).toEqual({ seesPictures: true, onThisComputer: true });
      expect(seen.map(({ path }) => path).sort()).toEqual(["/api/show", "/api/tags"]);
      expect(seen.find(({ path }) => path === "/api/show")!.body).toEqual({ model: "seer:1b" });
      expect(JSON.stringify(seen)).not.toContain(picture.dataBase64);
    });
    await withOllama({ vision: false }, async () => {
      expect(await ollamaPictureSupport("seer:1b")).toEqual({ seesPictures: false, onThisComputer: true });
    });
    // A model that lives on Ollama's servers is not one of this computer.
    await withOllama({ vision: true, tags: [{ name: "seer:1b", model: "seer:1b", remote_host: "https://ollama.com", remote_model: "seer" }] }, async () => {
      expect(await ollamaPictureSupport("seer:1b")).toEqual({ seesPictures: true, onThisComputer: false });
    });
  });

  it("gives the picture to a vision model in the images of the chat request", async () => {
    await withOllama({ vision: true }, async (seen) => {
      const answer = await askModel("ollama/seer:1b", { system: "Be brief.", prompt: "What is marked?", images: [picture] });
      expect(answer.text).toBe("Invented answer");
      const chat = seen.find(({ path }) => path === "/api/chat")!;
      expect(chat.body.messages[1]).toEqual({ role: "user", content: "What is marked?", images: [picture.dataBase64] });
    });
  });

  it("gives several together, each as what it is", async () => {
    const whole: ModelImage = { mimeType: "image/png", dataBase64: Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from("WHOLE-SCREEN")]).toString("base64") };
    await withOllama({ vision: true }, async (seen) => {
      const answer = await askModel("ollama/seer:1b", { system: "Be brief.", prompt: "What is marked?", images: [picture, whole] });
      expect(answer.text).toBe("Invented answer");
      const chat = seen.find(({ path }) => path === "/api/chat")!;
      expect(chat.body.messages[1]).toEqual({ role: "user", content: "What is marked?", images: [picture.dataBase64, whole.dataBase64] });
    });
  });

  it("refuses the picture for an Ollama model without vision, sending no chat request at all", async () => {
    await withOllama({ vision: false }, async (seen) => {
      const failure = await refusal("ollama/seer:1b", [picture]);
      expect(failure).toBeInstanceOf(Error);
      expect(failure.message).toContain("This model cannot take the picture, so nothing was sent.");
      expect(failure.unsent).toBe(true);
      expect(seen.some(({ path }) => path === "/api/chat")).toBe(false);
    });
  });

  it("refuses pictures for a program that has no picture input, before anything is started", async () => {
    for (const modelId of ["opencode", "openai-api/gpt-5", "grok", "agy"]) {
      const failure = await refusal(modelId, [picture]);
      expect(failure, modelId).toBeInstanceOf(Error);
      expect(failure.message, modelId).toContain("This model cannot take the picture, so nothing was sent.");
      expect(failure.unsent, modelId).toBe(true);
    }
  });

  it("gives Claude Code and Codex no picture without their program and its help, and never without a check that it may go", async () => {
    // No program on PATH: nothing is started, and the picture is not used.
    for (const modelId of ["claude", "codex"]) {
      const failure = await refusal(modelId, [picture]);
      expect(failure, modelId).toBeInstanceOf(Error);
      expect(failure.unsent, modelId).toBe(true);
    }
  });

  it("refuses a picture that is not what it says, one over the bound, and too many", async () => {
    await withOllama({ vision: true }, async (seen) => {
      const notJpeg: ModelImage = { mimeType: "image/jpeg", dataBase64: Buffer.from("<svg/>").toString("base64") };
      const tooBig: ModelImage = { mimeType: "image/jpeg", dataBase64: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(MODEL_IMAGE_LIMITS.bytes)]).toString("base64") };
      const notPng: ModelImage = { ...picture, mimeType: "image/png" };
      for (const images of [[notJpeg], [notPng], [tooBig], Array(MODEL_IMAGE_LIMITS.count + 1).fill(picture)]) {
        await expect(askModel("ollama/seer:1b", { system: "Be brief.", prompt: "What is marked?", images })).rejects.toThrow("This model cannot take the picture, so nothing was sent.");
      }
      expect(seen.some(({ path }) => path === "/api/chat")).toBe(false);
    });
  });
});

/** What asking with these pictures was refused with; a thrown error when the model answered instead. */
async function refusal(modelId: string, images: readonly ModelImage[]): Promise<Error & { unsent?: true }> {
  try {
    await askModel(modelId, { system: "Be brief.", prompt: "What is marked?", images });
  } catch (error) {
    return error as Error & { unsent?: true };
  }
  throw new Error("The request was not refused.");
}
