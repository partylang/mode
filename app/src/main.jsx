import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { applyTheme, AUTO } from "./themes.js";

// before the first paint, so the window does not flash another theme
try { applyTheme(JSON.parse(localStorage.getItem("mode.theme")) ?? AUTO); } catch { applyTheme(AUTO); }
import App from "./App.jsx";

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
