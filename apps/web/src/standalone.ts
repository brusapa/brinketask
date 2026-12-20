export const displayModeRequest = 'brinketask-display-mode';

export function identifyStandaloneWindow() {
  navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data === displayModeRequest)
      event.ports[0]?.postMessage(matchMedia('(display-mode: standalone)').matches);
  });
}
