// The notice that a newer Mode is there: a small card at the top of the
// window, from the moment a release is seen. It can be put away until the
// next release, or until "Check for Updates…" is chosen.
import { Download, X } from "lucide-react";

/** The first line of the release notes that says something. */
function firstLine(body) {
  const line = String(body || "").split("\n").map((l) => l.replace(/^[#*\-\s]+/, "").trim()).find(Boolean) || "";
  return line.length > 110 ? line.slice(0, 107) + "…" : line;
}

/** `unsaved`: how many files have changes; `running`: a program is running. Both are dealt with before the install, and said here. */
export default function UpdateNotice({ upd, unsaved, running }) {
  const { update, phase, progress, error, dismissed, dismiss, updateAndRestart, checkNow } = upd;
  if (!update || dismissed === update.version) return null;
  const before = [unsaved ? `${unsaved === 1 ? "1 file with changes is" : unsaved + " files with changes are"} saved first` : "", running ? "the running program is stopped" : ""].filter(Boolean).join(" and ");
  const label = phase === "downloading" ? `Downloading… ${progress}%` : phase === "installing" ? "Installing…" : phase === "ready" ? "Update and restart" : phase === "error" ? "Try again" : "Checking…";
  const can = phase === "ready" || phase === "error";
  const notes = firstLine(update.body);
  return (
    <div className="update" role="status">
      <Download size={18} aria-hidden="true" className="update-icon" />
      <div className="update-text">
        <b>Mode {update.version} is {phase === "ready" || phase === "installing" ? "ready" : "here"}</b>
        {notes && <span>{notes}</span>}
        {error
          ? <span className="bad" title={error}>{phase === "error" ? "The download did not finish: " : "It could not be installed: "}{error}</span>
          : <span className="muted">{before ? before[0].toUpperCase() + before.slice(1) + ". " : ""}macOS may ask for your password, then Mode starts again.</span>}
      </div>
      <button className="primary" disabled={!can} onClick={() => (phase === "error" ? checkNow() : updateAndRestart(upd.before))}>{label}</button>
      <button className="icon" aria-label="Later" title="Later" disabled={phase === "installing"} onClick={dismiss}><X size={16} aria-hidden="true" /></button>
    </div>
  );
}
