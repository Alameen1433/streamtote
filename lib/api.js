// Use the promise-based WebExtension namespace on both browser families.
export const api = globalThis.browser ?? globalThis.chrome;

// Firefox for Android exposes downloads.download, but the call never settles.
export async function isFirefoxAndroid() {
  return api.runtime.getURL('').startsWith('moz-extension:') &&
    (await api.runtime.getPlatformInfo()).os === 'android';
}
