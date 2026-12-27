// Use the promise-based WebExtension namespace on both browser families.
export const api = globalThis.browser ?? globalThis.chrome;
