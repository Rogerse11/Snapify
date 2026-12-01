export type Theme = 'system' | 'light' | 'dark';
let mql: MediaQueryList | null = null;
let current: Theme = 'system';

export function applyTheme(t: Theme) {
  current = t;
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0B1F3A');
  if (!mql) {
    mql = window.matchMedia('(prefers-color-scheme: dark)');
    mql.addEventListener('change', () => current === 'system' && applyTheme('system'));
  }
}
