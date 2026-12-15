// Learn Mode: a short tour you do in the real editor. Each step waits for the
// thing it asks for (a run, a race, a tab) and then moves on by itself.
import { Check, ChevronDown, ChevronUp, GraduationCap, X } from "lucide-react";
import { Confetti } from "./Tools.jsx";

// `event` is what App reports when the step's thing has happened; `hint` lights up a control; `open` is an example file.
export const LESSONS = [
  { id: "open", title: "Open a program", text: "Party turns Python into native ARM64 code. Start with fib.py from the examples.", open: "fib.py", label: "Open fib.py", event: "opened:fib.py" },
  { id: "badge", title: "Read the badge", text: "The pill after def fib says assembly: that function is native code. The line above the editor says the whole program compiles.", label: "Got it", manual: true },
  { id: "run", title: "Run it", text: "Run builds the file with Party and runs the binary. What it prints lands in Output.", keys: "⌘R", hint: "run", event: "ran" },
  { id: "race", title: "Race it", text: "Race runs the same file on Party and on CPython, side by side, and checks that both print the same thing.", keys: "⇧⌘R", hint: "race", event: "raced" },
  { id: "assembly", title: "See the machine code", text: "The Assembly window shows what Party wrote for this file, with your Python lines as comments.", keys: "⌘7", hint: "assembly", event: "bottom:assembly" },
  { id: "hybrid", title: "When Python stays Python", text: "Not everything compiles. In hybrid.py two functions stay with CPython, one of them because it uses collections.Counter, and each badge says why. fib and count_primes still become native code.", open: "hybrid.py", label: "Open hybrid.py", event: "opened:hybrid.py" },
  { id: "problems", title: "Ask why", text: "Problems lists every function that stayed with CPython and the reason, so you know what to change.", keys: "⌘6", hint: "problems", event: "bottom:problems" },
  { id: "disco", title: "Open a Disco notebook", text: "Disco is the notebook. Cells run on your own Python, so MLX, PyTorch and NumPy work as usual.", open: "collatz.ipynb", label: "Open collatz.ipynb", event: "opened:collatz.ipynb" },
  { id: "notebook", title: "Race inside a notebook", text: "Run every cell. Party compiles collatz and longest, and race() times them against plain Python.", keys: "⌘R", hint: "run", event: "disco:race" },
  { id: "terminal", title: "Open the terminal", text: "Your own shell, in the project's virtual environment. Try: python -m party fib.py -o fib", keys: "⌃`", hint: "terminal", event: "bottom:terminal" },
  { id: "search", title: "Find anything", text: "Search Everywhere finds files, actions and text. It is the fastest way around.", keys: "⌘P or Shift twice", hint: "search", event: "palette" },
  { id: "theme", title: "Make it yours", text: "Pick a theme. The editor, the terminal and every panel follow it.", hint: "theme", event: "theme" },
];

export function Coach({ learn, set, act }) {
  const { step, done, small } = learn;
  const finished = step >= LESSONS.length;
  const lesson = LESSONS[Math.min(step, LESSONS.length - 1)];
  const go = (i) => set({ ...learn, step: Math.max(0, Math.min(LESSONS.length, i)) });
  const complete = () => set({ ...learn, done: [...new Set([...done, lesson.id])], step: step + 1 });

  if (small) {
    return (
      <button className="coach-pill" onClick={() => set({ ...learn, small: false })} aria-label="Show the Learn Mode tour">
        <GraduationCap size={15} aria-hidden="true" />Learn Mode · {Math.min(step + 1, LESSONS.length)} of {LESSONS.length}<ChevronUp size={14} aria-hidden="true" />
      </button>
    );
  }
  return (
    <section className="coach" aria-label="Learn Mode">
      {finished && <Confetti run />}
      <header>
        <GraduationCap size={16} aria-hidden="true" /><b>Learn Mode</b>
        <span className="grow" />
        <button className="icon small" aria-label="Make the tour small" title="Make small" onClick={() => set({ ...learn, small: true })}><ChevronDown size={15} aria-hidden="true" /></button>
        <button className="icon small" aria-label="Close the tour" title="Close (Help > Learn Mode brings it back)" onClick={() => set({ ...learn, on: false })}><X size={15} aria-hidden="true" /></button>
      </header>
      <div className="coach-dots" role="list" aria-label="Steps">
        {LESSONS.map((l, i) => <button key={l.id} role="listitem" className={(i === step ? "at " : "") + (done.includes(l.id) ? "done" : "")} aria-label={`Step ${i + 1}: ${l.title}${done.includes(l.id) ? " (done)" : ""}`} aria-current={i === step ? "step" : undefined} title={l.title} onClick={() => go(i)} />)}
      </div>
      {finished ? (
        <div className="coach-body">
          <h3>You know Mode.</h3>
          <p>That was the whole loop: write Python, see what became native code, race it, and share the win. Open your own folder and try it on real work.</p>
          <div className="row"><button className="primary" onClick={() => act({ open: null, folder: true })}>Open a folder</button><button className="secondary" onClick={() => set({ ...learn, step: 0, done: [] })}>Start over</button></div>
        </div>
      ) : (
        <div className="coach-body" aria-live="polite">
          <div className="coach-n">Step {step + 1} of {LESSONS.length}{done.includes(lesson.id) && <span className="ok"><Check size={13} aria-hidden="true" />done</span>}</div>
          <h3>{lesson.title}</h3>
          <p>{lesson.text}</p>
          <div className="row">
            {lesson.open && <button className="primary" onClick={() => act({ open: lesson.open })}>{lesson.label}</button>}
            {lesson.manual && <button className="primary" onClick={complete}>{lesson.label}</button>}
            {lesson.keys && <span className="coach-keys">Press <kbd>{lesson.keys}</kbd>{lesson.hint ? ", or the button that is glowing." : "."}</span>}
            {!lesson.keys && lesson.hint && <span className="coach-keys">Use the button that is glowing.</span>}
          </div>
          <div className="coach-nav">
            {step > 0 ? <button className="link" onClick={() => go(step - 1)}>Back</button> : <span />}
            <button className="link" onClick={() => go(step + 1)}>Skip this step</button>
          </div>
        </div>
      )}
    </section>
  );
}
