import net from "node:net";
import { describe, expect, it, vi } from "vitest";
import { isPublicAddress, namedAddress, reach } from "./mcpReach.js";

const names: Record<string, string[]> = { "inside.test": ["10.0.0.1"], "both.test": ["1.1.1.1", "127.0.0.1"] };
vi.mock("node:dns", () => ({
  lookup: (name: string, _options: object, done: (error: Error | null, found: { address: string; family: number }[]) => void) =>
    names[name] ? done(null, names[name].map((address) => ({ address, family: 4 }))) : done(new Error("ENOTFOUND"), []),
}));

describe("addresses that somebody else names", () => {
  it("knows which ones are on the internet", () => {
    for (const address of ["1.1.1.1", "100.63.0.1", "172.32.0.1", "2606:4700::1111", "2a00::1"]) expect([address, isPublicAddress(address)]).toEqual([address, true]);
    for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:1.1.1.1", "64:ff9b::a00:1",
      "fe80::1", "fc00::1", "ff02::1", "2001:db8::1", "2002:7f00:1::", "nonsense"]) expect([address, isPublicAddress(address)]).toEqual([address, false]);
  });

  it("sends a request of a server elsewhere neither to this computer nor into the network, also not by a name", async () => {
    let calls = 0;
    const server = net.createServer((socket) => { calls++; socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo, here = `http://127.0.0.1:${port}`;
    for (const address of [here, `https://127.0.0.1:${port}/`, `https://localhost:${port}/`, `https://[::1]:${port}/`, "https://192.168.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::ffff:10.0.0.1]/", "https://169.254.169.254/latest"]) {
      expect(() => namedAddress(address, false), address).toThrow("private network");
      await expect(reach(new URL(address), { local: false })).rejects.toThrow("private network");
    }
    // They look like any other name, and only their addresses say where they are. One that is not public is enough.
    for (const name of ["inside.test", "both.test"]) await expect(reach(new URL(`https://${name}:${port}/`), { local: false })).rejects.toThrow(`${name} is on this computer or in a private network`);
    await expect(reach(new URL("https://nowhere.test/"), { local: false })).rejects.toThrow("Could not reach nowhere.test");
    expect(calls).toBe(0);
    expect((await reach(new URL(here), { local: true })).status).toBe(200);
    server.close();
    expect(() => namedAddress("http://a.test/", true)).toThrow("without https");
    expect(namedAddress("https://a.test/x", false).href).toBe("https://a.test/x");
  });
});
