window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); window.__advocateInstallPrompt = event; });
window.addEventListener("appinstalled", () => { window.__advocateInstallPrompt = null; window.__advocateInstalled = true; });
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(error => console.warn("PWA registration failed", error)));
}
