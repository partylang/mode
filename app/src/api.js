// Everything the window asks of the app goes through here. Inside Mode these
// are Tauri commands; in a plain browser (to look at the screens) mock.js
// answers with sample data.
const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
let backend;

async function load() {
  if (!backend) {
    if (inApp) {
      const [core, event] = await Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]);
      backend = { invoke: core.invoke, listen: (name, fn) => event.listen(name, (e) => fn(e.payload)) };
    } else {
      backend = (await import("./mock.js")).default;
    }
  }
  return backend;
}

export async function call(command, args) {
  return (await load()).invoke(command, args);
}

/** Listens to an event of the app; returns a function that stops listening. */
export function on(name, fn) {
  let stop = null, cancelled = false;
  load().then((b) => b.listen(name, fn)).then((un) => (cancelled ? un() : (stop = un)));
  return () => { cancelled = true; if (stop) stop(); };
}

/** Like on(), for a caller that must not miss the first event: resolves, once the app is listening, to the function that stops it. */
export async function listen(name, fn) {
  return (await load()).listen(name, fn);
}

export const isApp = inApp;
