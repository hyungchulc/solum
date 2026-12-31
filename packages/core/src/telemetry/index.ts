// Transparent, opt-in telemetry — the client core (#170, Slice 1). Preview and local storage only: nothing here
// opens a connection or sends anything. The transport is #134; the server and admin dashboard are #172.
export * from "./schema.js";
export * from "./scrub.js";
export * from "./store.js";
export * from "./consent.js";
export * from "./payload.js";
