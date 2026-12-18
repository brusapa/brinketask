export type Theme = 'system' | 'light' | 'dark';
const key = 'brinketask.theme';
export function currentTheme(): Theme {
  const value = localStorage.getItem(key);
  return value === 'light' || value === 'dark' ? value : 'system';
}
function apply(root: HTMLElement, systemDark: boolean) {
  const theme = currentTheme();
  root.classList.toggle('dark', theme === 'dark' || (theme === 'system' && systemDark));
}
export function setTheme(theme: Theme) {
  localStorage.setItem(key, theme);
  apply(
    document.documentElement,
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  );
}
export function followSystemColorScheme(root = document.documentElement) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const sync = () => apply(root, media.matches);
  sync();
  media.addEventListener('change', sync);
  return () => media.removeEventListener('change', sync);
}
