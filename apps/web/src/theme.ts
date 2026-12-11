const darkQuery = '(prefers-color-scheme: dark)';

/**
 * Follows the operating system colour scheme by toggling the `dark` class on <html>.
 * Returns a function that stops listening for changes.
 */
export function followSystemColorScheme(root: HTMLElement = document.documentElement): () => void {
  const media = window.matchMedia(darkQuery);
  const apply = () => root.classList.toggle('dark', media.matches);
  apply();
  media.addEventListener('change', apply);
  return () => media.removeEventListener('change', apply);
}
