import { requireNativeModule } from "expo";
import type { HomeLine } from "../phone/home";

const native = requireNativeModule<{
  exchange(host: string, port: number, key: string, request: Uint8Array<ArrayBuffer>, connectMs: number, waitMs: number): Promise<Uint8Array>;
  networks(): Promise<{ address: string; prefix: number }[]>;
}>("HomeLine");

/** `modules/home-line`: Swift on an iPhone and Kotlin on Android. */
export const home: HomeLine = {
  exchange(to, key, request, connectMs, waitMs) { const [host, port] = to.split(":"); return native.exchange(host!, Number(port), key, request, connectMs, waitMs); },
  networks: () => native.networks(),
};
