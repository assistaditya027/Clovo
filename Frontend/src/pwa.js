import { registerSW } from 'virtual:pwa-register';

// Register service worker
// immediate: true — activates the new SW as soon as it's ready
registerSW({
  immediate: true,
  onOfflineReady() {
    // App is fully cached and ready to work offline
  },
  onNeedRefresh() {
    // New version available — auto-update is on so this just fires silently
  },
});

// Offline / Online detection
if (typeof window !== 'undefined') {
  const OFFLINE_URL = '/offline.html';
  let isRedirecting = false;

  // Smooth fade + redirect helper
  function redirectWithFade(url) {
    if (isRedirecting) return;
    isRedirecting = true;
    document.documentElement.classList.add('going-offline');
    setTimeout(() => {
      window.location.replace(url);
    }, 240);
  }

  // Go offline → redirect to offline.html
  function goOffline() {
    if (window.location.pathname === OFFLINE_URL) return; // already there
    redirectWithFade(OFFLINE_URL);
  }

  // offline.html handles its OWN online redirect internally
  // pwa.js only needs to handle the case where the app is loaded
  // normally and the connection drops mid-session
  window.addEventListener('offline', goOffline);

  // If app boots with no internet, redirect immediately
  if (!navigator.onLine) {
    goOffline();
  }
}
