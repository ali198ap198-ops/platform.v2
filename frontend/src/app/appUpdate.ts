// Registers the service worker (production builds only) and tells the app
// when a new version is ready: the new worker waits until the user presses
// Uppdatera, then takes over and the page reloads once. Changes that wait
// to be sent are kept on the phone (src/offline), so a reload loses nothing.
import { ACTIVATE_MESSAGE } from "./serviceWorkerProtocol.ts";

/** How often an open app asks the server for a new version. */
export const UPDATE_CHECK_MS = 60 * 60 * 1000;

export interface AppUpdates {
  /** True when a new version waits for the user's go. */
  ready(): boolean;
  subscribe(listener: () => void): () => void;
  /** Lets the waiting version take over; the page then reloads. */
  activate(): void;
}

type Container = Pick<ServiceWorkerContainer, "controller" | "register" | "addEventListener">;

export interface AppUpdateOptions {
  container: Container | undefined;
  scriptUrl: string;
  reload: () => void;
  every?: (callback: () => void, ms: number) => void;
}

export function startAppUpdates({ container, scriptUrl, reload, every }: AppUpdateOptions): AppUpdates {
  let waiting: ServiceWorker | null = null;
  let activating = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  function offer(registration: ServiceWorkerRegistration) {
    // Without a controller this is the first install, not an update.
    if (!registration.waiting || !container?.controller) return;
    waiting = registration.waiting;
    notify();
  }

  function watch(registration: ServiceWorkerRegistration) {
    offer(registration);
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "installed") offer(registration);
      });
    });
    every?.(() => void registration.update().catch(() => undefined), UPDATE_CHECK_MS);
  }

  if (container) {
    // Only an update the user asked for reloads the page: the first
    // install also changes the controller, and must not.
    container.addEventListener("controllerchange", () => {
      if (activating) reload();
    });
    // Without a worker the app still works online; it only cannot start
    // without a connection, so there is nothing to tell the user here.
    container.register(scriptUrl).then(watch, () => undefined);
  }

  return {
    ready: () => waiting !== null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    activate() {
      if (!waiting || activating) return;
      activating = true;
      waiting.postMessage(ACTIVATE_MESSAGE);
    },
  };
}

/** Used where the app runs without a service worker (development, tests). */
export const NO_UPDATES: AppUpdates = {
  ready: () => false,
  subscribe: () => () => undefined,
  activate: () => undefined,
};
