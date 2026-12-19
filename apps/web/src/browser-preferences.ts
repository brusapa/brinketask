// These preferences can still be used for this page when browser storage is blocked.
const volatile = new Map<string, string>();

export function readBrowserPreference(key: string) {
  const fallback = volatile.get(key);
  if (fallback !== undefined) return fallback;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeBrowserPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    volatile.delete(key);
  } catch {
    volatile.set(key, value);
  }
}
