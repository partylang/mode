// Screenshots of the screens with sample data (src/mock.js), from the dev server: npm run dev, then npm run shots
import puppeteer from "puppeteer-core";
import fs from "node:fs";
const out = process.argv[2] || "shots";
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const click = async (page, text) => {
  const h = await page.evaluateHandle((t) => [...document.querySelectorAll("button")].find((b) => b.dataset.path === t || b.textContent.trim() === t || (t === "Open a folder" && b.textContent.trim().startsWith(t)) || b.getAttribute("aria-label") === t), text);
  if (!h.asElement()) throw new Error(`no button "${text}"`);
  await h.click();
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
for (const [name, shot, theme] of [["racing", "race", "light"], ["done", "done", "light"], ["done-dark", "done", "dark"]]) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((t) => { localStorage.clear(); localStorage.setItem("mode.onboarded", "true"); localStorage.setItem("mode.theme", JSON.stringify(t)); }, theme);
  await page.goto(`http://localhost:1430/?shot=${shot}`);
  if (name === "racing") await page.screenshot({ path: `${out}/welcome.png` });
  await click(page, "Open a folder");
  await page.waitForSelector(".tree-row");
  if (name === "racing") await page.screenshot({ path: `${out}/empty.png` });
  await click(page, "fib.py");
  await wait(400);
  await click(page, "Race");
  await wait(700);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (name === "done") {
    await click(page, "Search everywhere");
    await page.keyboard.type("fib");
    await wait(500);
    await page.screenshot({ path: `${out}/palette.png` });
    await page.keyboard.press("Escape");
    await click(page, "Find in Files");
    await page.keyboard.type("fib");
    await wait(500);
    await page.screenshot({ path: `${out}/find.png` });
    await click(page, "Packages");
    await click(page, "Problems");
    await wait(200);
    await page.screenshot({ path: `${out}/packages.png` });
    await click(page, "Project");
    await click(page, "explore.ipynb");
    await wait(400);
    await click(page, "Run this cell");
    await wait(500);
    await page.screenshot({ path: `${out}/disco.png` });
  }
  await page.close();
}
await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
