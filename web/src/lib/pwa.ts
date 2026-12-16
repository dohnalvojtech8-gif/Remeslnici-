/** Registrace service workeru (jen produkční build – ve vývoji by cache překážela). */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* bez service workeru aplikace funguje dál, jen bez offline režimu */
    });
  });
}
