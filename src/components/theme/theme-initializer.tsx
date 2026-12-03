export function ThemeInitializer() {
  const script = `try { var t = localStorage.getItem('kncc-theme-preference') || 'system'; var d = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches); document.documentElement.classList.toggle('dark', d); document.documentElement.dataset.theme = t; document.documentElement.style.colorScheme = d ? 'dark' : 'light'; } catch (_) {}`;
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
