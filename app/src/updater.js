// Mode updates itself, with Tauri's updater. It looks for a release when the
// app starts, every hour, and when the window comes back to the front after a
// while away. A release it finds is downloaded at once, in the background,
// and checked against the key in the app; it is installed only when the user
// presses "Update and restart". A check that fails says nothing unless the
// user asked for it: no release feed, or no network, is not their problem.
//
// A build without an update key (one made from a clone) never looks.
import { useCallback, useEffect, useRef, useState } from "react";
import { call, isApp } from "./api.js";

export const CHECK_EVERY_MS = 60 * 60 * 1000;
export const FIRST_CHECK_DELAY_MS = 20 * 1000;
/** A window that comes back to the front checks again, but not more often than this. */
export const REFOCUS_CHECK_MIN_MS = 10 * 60 * 1000;

/** "1.2.3" > "1.2" > "1.1.9"; a leading v and anything after a dash are left out. */
export function cmpVersion(a, b) {
  const parts = (v) => String(v || "").replace(/^v/, "").split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * phase: idle | checking | downloading | ready | installing | error
 * update: what was found ({ version, body }), once there is one
 * checkNow() resolves to "found" | "none" | "error" | "off"; `error` holds why.
 * updateAndRestart(before) runs `before` (save the files, stop the program),
 * installs what was downloaded and starts Mode again.
 */
export function useUpdater() {
  const [on, setOn] = useState(false);
  const [phase, setPhase] = useState("idle");
  const [update, setUpdate] = useState(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [dismissed, setDismissed] = useState("");            // the version the notice was put away for
  const busy = useRef(false), found = useRef(null), lastCheck = useRef(Date.now()), enabled = useRef(false);

  useEffect(() => {
    if (!isApp) return;
    call("updates_on").then((yes) => { enabled.current = !!yes; setOn(!!yes); }, () => {});
  }, []);

  const runCheck = useCallback(async () => {
    if (!enabled.current) return "off";
    if (busy.current || found.current) return found.current ? "found" : "none";
    busy.current = true;
    lastCheck.current = Date.now();
    setError("");
    try {
      setPhase("checking");
      const { check } = await import("@tauri-apps/plugin-updater");
      const u = await check({ timeout: 30000 });
      if (!u) { setPhase("idle"); return "none"; }
      setUpdate({ version: String(u.version), body: u.body || "" });
      setPhase("downloading"); setProgress(0);
      let total = 0, got = 0;
      await u.download((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength || 0;
        else if (ev.event === "Progress") { got += ev.data.chunkLength; if (total) setProgress(Math.min(100, Math.round((got / total) * 100))); }
      });
      found.current = u;
      setPhase("ready");
      return "found";
    } catch (e) {
      // What was seen stays on show with the reason; the next check starts over.
      setError(String(e)); setPhase("error");
      return "error";
    } finally { busy.current = false; }
  }, []);

  useEffect(() => {
    if (!on) return undefined;
    const first = setTimeout(runCheck, FIRST_CHECK_DELAY_MS);
    const hourly = setInterval(runCheck, CHECK_EVERY_MS);
    const front = () => {
      if (document.visibilityState === "hidden" || Date.now() - lastCheck.current < REFOCUS_CHECK_MIN_MS) return;
      runCheck();
    };
    window.addEventListener("focus", front);
    document.addEventListener("visibilitychange", front);
    return () => { clearTimeout(first); clearInterval(hourly); window.removeEventListener("focus", front); document.removeEventListener("visibilitychange", front); };
  }, [on, runCheck]);

  const updateAndRestart = useCallback(async (before) => {
    const u = found.current;
    if (!u) return;
    setError("");
    try {
      if (before) await before();
      setPhase("installing");
      await u.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      // The download is kept: pressing the button again installs it.
      setError(String(e)); setPhase("ready");
    }
  }, []);

  /** A check the user asked for: the notice comes back if it was put away. */
  const checkNow = useCallback(() => { setDismissed(""); return runCheck(); }, [runCheck]);
  const dismiss = useCallback(() => { if (update) setDismissed(update.version); }, [update]);

  return { on, phase, update, progress, error, dismissed, checkNow, updateAndRestart, dismiss };
}
