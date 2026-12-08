export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener(
    "load",
    () =>
      navigator.serviceWorker
        .register("/sw.js")
        .then(async (registration) => {
          await navigator.serviceWorker.ready;
          const cache = await caches.open("meshpay-app-shell-v1");
          const resources = performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter(
              (url) =>
                new URL(url).origin === location.origin &&
                new URL(url).pathname.startsWith("/assets/"),
            );
          await Promise.all(
            resources.map((url) => cache.add(url).catch(() => {})),
          );
          registration.update().catch(() => {});
        })
        .catch(() => {}),
    { once: true },
  );
}
