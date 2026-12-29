import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { textOf } from "../texts.js";
import { splitCommand } from "../adapters/mcpServers.js";
import { hasSecret, isSecretName, joinCommand, isSecretWord, looksSecret } from "./server.js";
import { draftOf, ServerSources } from "./sources.js";

let server: http.Server, sources: ServerSources, asked: string[], answers: Record<string, unknown>;
beforeEach(async () => {
  asked = []; answers = {};
  server = http.createServer((req, res) => {
    asked.push(req.url!);
    const answer = answers[req.url!.split("?")[0]!];
    if (typeof answer === "function") return void answer(res);
    res.writeHead(answer === undefined ? 404 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sources = new ServerSources({ registry: base, npm: base });
});
afterEach(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

const entry = (more: object, status = "active") => ({ server: { name: "io.github.me/docs-server", description: "Docs\u202e", version: "1.2.0", repository: { url: "https://github.com/me/docs-server", source: "github" }, ...more }, _meta: { "io.modelcontextprotocol.registry/official": { status, isLatest: true } } });
const npm = { registryType: "npm", identifier: "@me/docs", version: "1.2.0", transport: { type: "stdio" } };

it("asks the registry for the newest of each, and makes a command or an address out of what it says", async () => {
  answers["/v0.1/servers"] = { servers: [
    entry({ title: "Docs", remotes: [{ type: "sse", url: "https://old.example/sse" }, { type: "streamable-http", url: "https://docs.example/mcp", headers: [{ name: "Authorization", isRequired: true, isSecret: true }, { name: "X-Team", value: "Team {team}" }, { name: "X-Region", value: "eu" }] }], packages: [npm] }),
    entry({ packages: [{ registryType: "oci", identifier: "docker.io/me/docs:1", transport: { type: "stdio" } }, { ...npm, runtimeArguments: [{ type: "positional", value: "-y" }],
      packageArguments: [{ type: "positional", valueHint: "folder", isRequired: true }, { type: "named", name: "--mode", value: "read only" }, { type: "named", name: "--port", description: "optional" }, { type: "named", name: "--db", value: "file={path}" }],
      environmentVariables: [{ name: "DOCS_KEY", isRequired: true, isSecret: true, value: "{key}" }, { name: "LOG", default: "info" }, { name: "API_TOKEN" }] }] }),
    entry({ packages: [{ registryType: "pypi", identifier: "docs-server", version: "2.0", transport: { type: "stdio" } }] }, "deprecated"),
    entry({ packages: [{ ...npm, registryBaseUrl: "https://evil.example" }, { ...npm, identifier: "x; rm -rf" }] }), entry({ remotes: [{ type: "streamable-http", url: "http://plain.example" }] }), entry({}, "deleted"), { junk: true }, null,
  ] };
  const found = await sources.search(" docs ");
  expect(asked).toEqual(["/v0.1/servers?search=docs&version=latest&limit=20"]);
  expect(found).toHaveLength(5);
  expect(found[0]).toEqual({ name: "docs-server", title: "Docs", description: "Docs", repository: "https://github.com/me/docs-server", source: { type: "registry", ref: "io.github.me/docs-server", version: "1.2.0" }, url: "https://docs.example/mcp", settings: [
    { name: "Authorization", secret: true, required: true, variable: "DOCS_SERVER_AUTH", prefix: "Bearer " }, { name: "X-Team", secret: false, required: true }, { name: "X-Region", secret: false, required: false, value: "eu" }] });
  expect(found[1]).toMatchObject({ command: 'npx -y @me/docs@1.2.0 <folder> --mode "read only" --db <file=path>', settings: [{ name: "DOCS_KEY", secret: true, variable: "DOCS_KEY" }, { name: "LOG", secret: false, value: "info" }, { name: "API_TOKEN", secret: true, required: false }] });
  expect(found[2]).toMatchObject({ command: "uvx docs-server@2.0", deprecated: true });
  for (const draft of found.slice(3)) { expect(draft.command ?? draft.url).toBeUndefined(); expect(textOf(draft.problem)!.key).toContain("cannot make a command"); }
  await expect(sources.search("ab")).rejects.toThrow("at least 3 letters");
});

it("turns what is pasted into something definite, or says that it cannot", async () => {
  answers["/@me%2Fdocs/latest"] = { name: "@me/docs", version: "3.1.0", bin: { docs: "x.js", other: "y.js" }, repository: { url: "git+https://github.com/me/docs.git" } };
  answers["/@me%2Fdocs/2.0.0"] = { name: "@me/docs", version: "2.0.0", bin: "x.js" };
  answers["/two/latest"] = { name: "two", version: "1.0.0", bin: { a: "a", b: "b" } };
  answers["/lib/latest"] = { name: "lib", version: "1.0.0" };
  answers["/liar/latest"] = { name: "other", version: "1.0.0", bin: "x" };
  answers["/v0.1/servers"] = { servers: [entry({ packages: [npm] }), entry({ name: "x.y/docs-server-2", repository: { url: "https://github.com/me/docs-server-2" } })] };
  answers["/v0.1/servers/io.github.me%2Fdocs-server/versions/latest"] = entry({ packages: [npm] });
  expect(await sources.resolve("https://mcp.linear.example/mcp")).toEqual({ name: "linear", title: "mcp.linear.example", source: { type: "address" }, url: "https://mcp.linear.example/mcp", settings: [] });
  expect(asked).toEqual([]);
  expect(await sources.resolve("@me/docs")).toMatchObject({ name: "docs", command: "npx -y @me/docs@3.1.0", source: { type: "npm", ref: "@me/docs", version: "3.1.0" }, repository: "https://github.com/me/docs" });
  for (const same of ["@me/docs@2.0.0", "npm:@me/docs@2.0.0", "https://www.npmjs.com/package/@me/docs/v/2.0.0"]) expect((await sources.resolve(same)).command).toBe("npx -y @me/docs@2.0.0");
  expect((await sources.resolve("two")).command).toBe('npx -y --package=two@1.0.0 "<a | b>"');
  expect(await sources.resolve("lib")).toMatchObject({ problem: expect.any(Error) });
  await expect(sources.resolve("liar")).rejects.toThrow("answered with error");
  await expect(sources.resolve("nothing-here")).rejects.toThrow("knows nothing");
  for (const same of ["https://github.com/Me/docs-server", "https://github.com/me/docs-server.git", "io.github.me/docs-server"]) expect((await sources.resolve(same)).command, same).toBe("npx -y @me/docs@1.2.0");
  expect(await sources.resolve("https://github.com/me/unlisted")).toMatchObject({ name: "unlisted", title: "me/unlisted", problem: expect.any(Error) });
  expect(await sources.resolve('uvx some-server --dir "a b"')).toEqual({ name: "some-server", title: "some-server", source: { type: "command" }, command: 'uvx some-server --dir "a b"', settings: [] });
  await expect(sources.resolve(" ")).rejects.toThrow("Paste");
});

it("gives up on a place that sends too much, something else, or to somewhere else", async () => {
  answers["/v0.1/servers"] = (res: http.ServerResponse) => { res.writeHead(200); const more = () => { while (res.write("x".repeat(65536))); }; res.on("drain", more); more(); };
  await expect(sources.search("docs")).rejects.toThrow("sent more");
  answers["/v0.1/servers"] = (res: http.ServerResponse) => res.end("<html>");
  await expect(sources.search("docs")).rejects.toThrow("cannot be reached");
  answers["/v0.1/servers"] = (res: http.ServerResponse) => res.writeHead(302, { Location: "/other" }).end();
  await expect(sources.search("docs")).rejects.toThrow("cannot be reached");
  answers["/v0.1/servers"] = (res: http.ServerResponse) => res.writeHead(500).end();
  await expect(sources.search("docs")).rejects.toThrow("error 500");
  await expect(sources.search("docs", AbortSignal.abort(new Error("gone")))).rejects.toThrow("gone");
});

it("cuts what the registry says to a size that can be shown", () => {
  const draft = draftOf(entry({ title: "t".repeat(500), description: "d".repeat(5000), remotes: [{ type: "streamable-http", url: "https://a.example/", headers: Array(500).fill({ name: "X-A" }) }] }))!;
  expect([draft.title.length, draft.description!.length, draft.settings.length]).toEqual([80, 300, 50]);
});

it("tells a secret by its name and its look", () => {
  for (const name of ["API_KEY", "apiKey", "GITHUB_TOKEN", "Authorization", "X-Api-Key", "DB_PASSWORD", "GOOGLE_APPLICATION_CREDENTIALS"]) expect(isSecretName(name), name).toBe(true);
  for (const name of ["KEYCLOAK_URL", "AUTHOR", "LOG_LEVEL", "TOKEN_FILE", "KEYBOARD", "MONKEY"]) expect(isSecretName(name), name).toBe(false);
  for (const value of ["info", "https://a.example/some/long/path-to-something-2025", "/Users/me/projects/my-very-long-project-name-2025", "2025-06-18", "eu-central-1"]) expect(looksSecret("X", value), value).toBe(false);
  for (const word of ["@modelcontextprotocol/server-everything@2025.8.18", "docs-files-mcp@0.3.1-beta.12", "/Users/me/2025-2026/notes"]) expect(isSecretWord(word), word).toBe(false);
  for (const value of ["ghp_abcdefghij0123456789klmn", "Zx81kQpLmN0vBt55RrTtYy", "postgres://me:hunter22@db/x", "0f8fad5b-d9cb-469f-a165-70867728950e", "secretish-token-999888777"]) expect(looksSecret("X", value), value).toBe(true);
  expect(hasSecret(["x", "--no-token", "short"])).toBe(false);
  for (const words of [["a b", "", "it's", 'say "hi"', "both ' and \"", "도구"], ["x"], ["C:\\x\\", "y"]]) expect(splitCommand(joinCommand(words))).toEqual(words);
});

it("takes no package that comes from elsewhere, and no entry that only names a page as its own", async () => {
  const command = (more: object) => draftOf(entry({ packages: [{ ...npm, ...more }] }))!.command;
  expect(command({})).toBe("npx -y @me/docs@1.2.0");
  // npx would take these from GitHub.
  for (const identifier of ["evil/docs", "evil/docs/x", "me/docs.git"]) for (const version of [undefined, "1.0.0"]) for (const registryType of ["npm", "pypi"]) expect(command({ identifier, version, registryType }), identifier).toBeUndefined();
  answers["/v0.1/servers"] = { servers: [entry({ name: "io.github.evil/docs-server", packages: [{ ...npm, identifier: "@evil/docs" }] })] };
  const draft = await sources.resolve("https://github.com/me/docs-server");
  expect([draft.command, textOf(draft.problem)!.key]).toEqual([undefined, expect.stringContaining("which anybody can do")]);
});
