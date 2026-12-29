/// <reference types="vite/client" />

/** The packaged webview has no authenticated daemon transport yet (#20).
 * A successful HTTP health check or a child's startup receipt alone is not
 * authorization for the webview's requests. Vite/browser development uses
 * its existing same-origin proxy; it never chooses a fixed remote endpoint.
 */
export const packagedDaemonUnavailable = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !import.meta.env.DEV
