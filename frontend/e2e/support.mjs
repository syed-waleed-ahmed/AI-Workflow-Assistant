// What the browser journey is written with: a browser session on the app, and a list of results.
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BROWSERS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

// The README uses the desktop screenshots, and a high-density screen draws a 1x image soft.
export const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2 };
export const PHONE = {
  width: 390,
  height: 844,
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The browser named by BROWSER_PATH, or the first one installed in a usual place. */
export function findBrowser() {
  return process.env.BROWSER_PATH ?? BROWSERS.find((candidate) => fs.existsSync(candidate));
}

/** The checks of a run, printed as they happen. */
export class Results {
  passed = 0;
  failed = 0;

  check(name, ok, detail = "") {
    if (ok) this.passed += 1;
    else this.failed += 1;
    console.log(ok ? `  PASS  ${name}` : `  FAIL  ${name}  ${detail}`);
  }
}

/** One browser page on the app, with screenshots and downloads saved to `outputDir`. */
export class Session {
  /** Console errors, page errors and failed requests seen along the way. */
  problems = [];

  constructor({ browser, page, baseUrl, outputDir }) {
    this.browser = browser;
    this.page = page;
    this.baseUrl = baseUrl;
    this.outputDir = outputDir;
    this.downloadDir = path.join(outputDir, "downloads");
  }

  static async open({ executablePath, baseUrl, outputDir }) {
    const browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ["--no-first-run"],
    });
    const session = new Session({ browser, page: await browser.newPage(), baseUrl, outputDir });
    await session.page.setViewport(DESKTOP);
    await session.#allowDownloads();
    session.#recordProblems();
    return session;
  }

  async #allowDownloads() {
    fs.mkdirSync(this.downloadDir, { recursive: true });
    const devtools = await this.page.createCDPSession();
    await devtools.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: this.downloadDir,
    });
  }

  #recordProblems() {
    this.page.on("console", (message) => {
      if (message.type() === "error") {
        this.problems.push(`console: ${message.text().slice(0, 300)}`);
      }
    });
    this.page.on("pageerror", (error) => {
      this.problems.push(`pageerror: ${String(error).slice(0, 300)}`);
    });
    this.page.on("response", (response) => {
      const url = response.url();
      const status = response.status();
      const expected = url.includes("/auth/me") || url.includes("_rsc");
      if (status >= 500 || (status >= 400 && !expected)) {
        const method = response.request().method();
        this.problems.push(`http ${status} ${method} ${url.replace(this.baseUrl, "")}`);
      }
    });
  }

  /** Opens a page of the app and waits until it is quiet, then `settleMs` longer. */
  async open(route, settleMs = 0) {
    await this.page.goto(`${this.baseUrl}${route}`, { waitUntil: "networkidle0" });
    await sleep(settleMs);
  }

  get url() {
    return this.page.url();
  }

  get pathname() {
    return new URL(this.url).pathname;
  }

  /** A picture for a person to look at. A whole page can be more than the browser draws at once. */
  async screenshot(name, { fullPage = true } = {}) {
    const file = path.join(this.outputDir, `${name}.png`);
    try {
      await this.page.screenshot({ path: file, fullPage });
    } catch (error) {
      if (!fullPage) throw error;
      console.log(`  NOTE  ${name}: the whole page could not be drawn, so this is the screen only`);
      await this.page.screenshot({ path: file, fullPage: false });
    }
  }

  /** The visible text of the page. */
  text() {
    return this.page.evaluate(() => document.body.innerText);
  }

  count(selector) {
    return this.page.$$eval(selector, (elements) => elements.length);
  }

  /** By how many pixels the page is wider than the screen. */
  horizontalOverflow() {
    return this.page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  }

  /** Clicks the first visible element of `selector` whose text starts with `text`. */
  async clickText(text, selector = "button, a, [role=menuitem]") {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      for (const handle of await this.page.$$(selector)) {
        const matches = await handle.evaluate((element, start) => {
          const { width, height } = element.getBoundingClientRect();
          const visible =
            width > 0 && height > 0 && getComputedStyle(element).visibility !== "hidden";
          return visible && element.textContent.trim().startsWith(start);
        }, text);
        if (matches) {
          await handle.click();
          return;
        }
      }
      await sleep(200);
    }
    throw new Error(`no visible ${selector} starting with "${text}"`);
  }

  /** Submits the form on the page and waits for the page it leads to. */
  async submitForm() {
    await Promise.all([
      this.page.waitForNavigation({ waitUntil: "networkidle0" }),
      this.page.click("button[type=submit]"),
    ]);
  }

  /** Calls the API from the page, as the person who is signed in. */
  api(route, init = {}) {
    return this.page.evaluate(
      async (route, init) => {
        const csrf = document.cookie
          .split("; ")
          .find((cookie) => cookie.startsWith("awa_csrf="))
          ?.split("=")[1];
        const response = await fetch(`/api/v1${route}`, {
          ...init,
          headers: {
            "Content-Type": "application/json",
            ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}),
          },
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
      },
      route,
      init,
    );
  }

  /** Runs `start`, which begins a download, and returns the path of the file, or null. */
  async download(extension, start) {
    const files = () => fs.readdirSync(this.downloadDir).filter((name) => name.endsWith(extension));
    // A report with the same title gets the same file name, so a file of an earlier run would be
    // overwritten and look like no download.
    for (const old of files()) fs.rmSync(path.join(this.downloadDir, old), { force: true });
    await start();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(250);
      const [name] = files();
      if (name) return path.join(this.downloadDir, name);
    }
    return null;
  }

  close() {
    return this.browser.close();
  }
}
