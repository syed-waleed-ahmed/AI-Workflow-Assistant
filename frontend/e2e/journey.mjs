// Browser journey through the real UI, against a running deployment.
//
//   BASE_URL=https://your-app.vercel.app BROWSER_PATH=/path/to/chrome npm run e2e
//
// Registers a throwaway account, uploads public/samples/sample_sales.csv through the upload
// control, runs ONE real analysis (this uses model quota), checks the report, exports, themes,
// phone-width layout and sign-out/sign-in, then deletes the account. Screenshots and
// downloads go to e2e/output/. Exits non-zero if any check fails.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP, findBrowser, PHONE, Results, Session, sleep } from "./support.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const OUTPUT_DIR = path.resolve(process.env.E2E_OUTPUT ?? path.join(HERE, "output"));
const SAMPLE = path.join(HERE, "..", "public", "samples", "sample_sales.csv");
const QUESTION =
  "Analyze regional sales performance, identify underperforming regions, calculate revenue growth, and recommend actions.";
const ANALYSIS_TIMEOUT_MS = 420_000;
const UUID = /^[0-9a-f-]{36}$/;

const results = new Results();
const check = results.check.bind(results);
const account = {
  name: "Browser Tester",
  email: `e2e-${Date.now()}@example.com`,
  password: "E2e-browser-pass-42",
};

async function visitLandingPage(session) {
  await session.open("/");
  const title = await session.page.title();
  check("landing page renders", title.length > 0 && (await session.page.$("h1")) !== null);
  await session.screenshot("01-landing", { fullPage: false });
  await session.screenshot("01-landing-full");
}

async function register(session) {
  await session.open("/register");
  await session.page.click("button[type=submit]");
  await sleep(400);
  const errors = await session.count("[role=alert], [aria-invalid=true]");
  check("empty registration shows validation errors", errors > 0, `found ${errors}`);

  await session.page.type('input[name="name"]', account.name);
  await session.page.type('input[name="email"]', account.email);
  await session.page.type('input[name="password"]', account.password);
  await session.screenshot("02-register", { fullPage: false });
  await session.submitForm();
  check("registration lands on the dashboard", session.pathname === "/app", session.url);
  await sleep(800);
  await session.screenshot("03-dashboard-empty");
}

/** Uploads the sample through the UI and returns the dataset it became. */
async function uploadSample(session) {
  await session.open("/app/analyses/new");
  let input = await session.page.$("input[type=file]");
  if (!input) {
    await session.open("/app/datasets");
    await session.clickText("Upload");
    input = await session.page.waitForSelector("input[type=file]", { timeout: 10_000 });
  }
  await input.uploadFile(SAMPLE);
  const uploaded = await session.page
    .waitForFunction(() => /dataset=|\/app\/datasets\/[0-9a-f-]{36}/.test(location.href), {
      timeout: 60_000,
    })
    .then(() => true)
    .catch(() => false);
  await sleep(1500);

  const { body } = await session.api("/datasets");
  check(
    "upload through the UI created a dataset",
    uploaded && body?.total === 1,
    JSON.stringify(body)?.slice(0, 200),
  );
  const dataset = body.items[0];
  check(
    "uploaded dataset was profiled",
    dataset.row_count === 2400 && dataset.column_count === 11,
    `${dataset.row_count}x${dataset.column_count}`,
  );
  return dataset;
}

async function visitDataset(session, dataset) {
  await session.open(`/app/datasets/${dataset.id}`, 1000);
  const text = await session.text();
  check(
    "dataset workspace shows columns and preview",
    text.includes("region") && text.includes("ORD-"),
    "missing column or preview rows",
  );
  await session.screenshot("04-dataset-workspace");
}

/** Asks the question through the UI and returns the id of the analysis it started. */
async function startAnalysis(session, dataset) {
  const composer = 'textarea[placeholder^="What would you like"]';
  await session.open(`/app/analyses/new?dataset=${dataset.id}`);
  await session.page.waitForSelector(composer, { visible: true });
  await session.page.type(composer, QUESTION);
  await session.screenshot("05-new-analysis", { fullPage: false });
  await Promise.all([
    session.page.waitForFunction(() => /\/app\/analyses\/[0-9a-f-]{36}/.test(location.pathname), {
      timeout: 30_000,
    }),
    session.clickText("Start analysis", "button"),
  ]);
  const analysisId = session.pathname.split("/").pop();
  check("analysis started and opened its workspace", UUID.test(analysisId), session.url);
  return analysisId;
}

/** Waits for the run to end, with one screenshot on the way, and returns the analysis. */
async function waitForAnalysis(session, analysisId) {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  let status = "queued";
  let photographed = false;
  while (elapsed() < ANALYSIS_TIMEOUT_MS) {
    status = (await session.api(`/analyses/${analysisId}`)).body?.status;
    if (!photographed && elapsed() > 12_000) {
      await session.screenshot("06-analysis-running", { fullPage: false });
      photographed = true;
    }
    if (["completed", "failed", "cancelled"].includes(status)) break;
    await sleep(3000);
  }
  const seconds = Math.round(elapsed() / 1000);
  const analysis = (await session.api(`/analyses/${analysisId}`)).body;
  check(
    `analysis completed in the browser (${seconds}s)`,
    status === "completed",
    `status=${status} error=${analysis?.error}`,
  );
  return analysis;
}

async function checkConversation(session) {
  await sleep(3000);
  const text = await session.text();
  check(
    "report is rendered inline in the conversation",
    /Executive summary|Key metrics/i.test(text),
  );
  check("verification badge is shown", /agrees? with the computed results/i.test(text));
  const charts = await session.count(".recharts-wrapper, [role=img]");
  check("charts are rendered from report data", charts > 0, `charts=${charts}`);
  const running = await session.count("[data-state=running]");
  check(
    "no timeline step is left spinning after completion",
    running === 0,
    `running steps=${running}`,
  );
  await session.screenshot("07-analysis-report");
}

async function checkReportPage(session, reportId) {
  await session.open(`/app/reports/${reportId}`, 1500);
  await session.screenshot("08-report-page");
  const reference = await session.page.$("::-p-text(E1)");
  check("evidence references are present on the report page", reference !== null);

  for (const [label, extension, signature] of [
    ["PDF (.pdf)", ".pdf", "%PDF"],
    ["Excel (.xlsx)", ".xlsx", "PK"],
    ["Markdown (.md)", ".md", "# "],
  ]) {
    const file = await session.download(extension, async () => {
      await session.clickText("Export", "button");
      await session.clickText(label);
    });
    const start = file ? fs.readFileSync(file).subarray(0, 4).toString("latin1") : "";
    check(
      `export ${extension} downloads a valid file`,
      start.startsWith(signature),
      `file=${file} start=${JSON.stringify(start)}`,
    );
    await session.page.keyboard.press("Escape");
  }
}

async function checkFollowUp(session, analysisId) {
  await session.open(`/app/analyses/${analysisId}`);
  const composer = await session.page.$('textarea[placeholder^="Ask a follow-up"]');
  check("follow-up composer is available after completion", composer !== null);
}

async function visitOtherPages(session) {
  for (const [route, name] of [
    ["/app", "09-dashboard"],
    ["/app/datasets", "10-datasets"],
    ["/app/analyses", "11-analyses"],
    ["/app/settings", "13-settings"],
  ]) {
    await session.open(route, 800);
    await session.screenshot(name);
  }
  check(
    "settings page shows usage against limits",
    /of\s+10|\/\s*10/.test(await session.text()),
    "no usage figures",
  );

  // Reports are listed, exported and deleted from the analyses page.
  await session.open("/app/analyses");
  check(
    "analyses list offers the latest report's export",
    (await session.page.$('button[aria-label^="Export report"]')) !== null,
  );
  await session.open("/app/reports");
  check(
    "old reports address redirects to analyses",
    session.pathname === "/app/analyses",
    session.url,
  );
}

async function openCommandPalette(session) {
  const { keyboard } = session.page;
  await keyboard.down("Control");
  await keyboard.press("k");
  await keyboard.up("Control");
  await sleep(300);
  check(
    "Ctrl+K opens the command palette",
    (await session.page.$('[role="dialog"] [cmdk-input]')) !== null,
  );
  await session.screenshot("12-command-palette");
  await keyboard.press("Escape");
}

/** Visits `pages` ([route, screenshot, full page]) in a theme and checks that it is applied. */
async function visitInTheme(session, theme, pages) {
  await session.page.evaluate((value) => localStorage.setItem("theme", value), theme);
  for (const [route, name, fullPage] of pages) {
    await session.open(route, 1000);
    const dark = await session.page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    );
    check(`${theme} theme applied on ${route}`, dark === (theme === "dark"));
    await session.screenshot(name, { fullPage });
  }
}

async function checkRounding(session, reportId) {
  await session.open(`/app/reports/${reportId}`);
  // The Methodology section shows the computed values as they are.
  const [summary] = (await session.text()).split("Methodology");
  const unrounded = summary.match(/\d,\d{3}\.\d{3,}/g) ?? [];
  check(
    "key metrics are rounded for reading (no 3+ decimal values in the summary)",
    unrounded.length === 0,
    unrounded.join(", "),
  );
}

async function visitOnPhone(session, { dataset, analysisId, reportId }) {
  await session.page.setViewport(PHONE);
  for (const [route, name] of [
    ["/", "17-mobile-landing"],
    ["/app", "18-mobile-dashboard"],
    [`/app/datasets/${dataset.id}`, "19-mobile-dataset"],
    [`/app/analyses/${analysisId}`, "20-mobile-analysis"],
    [`/app/reports/${reportId}`, "21-mobile-report"],
    ["/app/settings", "22-mobile-settings"],
  ]) {
    await session.open(route, 1000);
    const overflow = await session.horizontalOverflow();
    check(
      `no horizontal page scroll at 390px on ${route}`,
      overflow <= 0,
      `overflow=${overflow}px`,
    );
    await session.screenshot(name, { fullPage: false });
  }

  const navigation = await session.page.$('[aria-label="Open navigation"]');
  check("mobile navigation button is present", navigation !== null);
  if (navigation) {
    await navigation.click();
    await sleep(500);
    await session.screenshot("23-mobile-nav", { fullPage: false });
    await session.page.keyboard.press("Escape");
  }
  await session.page.setViewport(DESKTOP);
}

async function signOutAndIn(session) {
  await session.open("/app");
  await session.api("/auth/logout", { method: "POST" });
  await session.open("/app/analyses");
  check("signed-out visitor is sent to sign in", session.pathname === "/login", session.url);

  await session.page.type('input[name="email"]', account.email);
  await session.page.type('input[name="password"]', account.password);
  await session.submitForm();
  await sleep(1000);
  const { body } = await session.api("/reports");
  check(
    "report is still there after signing back in",
    body?.total === 1,
    JSON.stringify(body)?.slice(0, 120),
  );
}

async function deleteAccount(session) {
  const deleted = await session
    .api("/users/me/delete", {
      method: "POST",
      body: JSON.stringify({ password: account.password }),
    })
    .catch(() => null);
  check("cleanup: test account deleted", deleted?.status === 204, String(deleted?.status));
}

async function walkJourney(session) {
  await visitLandingPage(session);
  await register(session);

  const dataset = await uploadSample(session);
  await visitDataset(session, dataset);

  const analysisId = await startAnalysis(session, dataset);
  const analysis = await waitForAnalysis(session, analysisId);
  await checkConversation(session);

  const reportId = analysis.messages.find((message) => message.role === "assistant")?.report_id;
  await checkReportPage(session, reportId);
  await checkFollowUp(session, analysisId);
  await visitOtherPages(session);
  await openCommandPalette(session);

  await visitInTheme(session, "dark", [
    [`/app/reports/${reportId}`, "14-report-dark", false],
    ["/app", "15-dashboard-dark", false],
    ["/", "16-landing-dark", true],
  ]);
  await visitInTheme(session, "light", [
    [`/app/reports/${reportId}`, "24-report-light", true],
    [`/app/analyses/${analysisId}`, "25-analysis-light", false],
    [`/app/datasets/${dataset.id}`, "26-dataset-light", false],
    ["/", "27-landing-light", false],
  ]);
  await checkRounding(session, reportId);
  await visitOnPhone(session, { dataset, analysisId, reportId });
  await signOutAndIn(session);
}

function printProblems(problems) {
  const unexpected = problems.filter((problem) => !problem.includes("/auth/logout"));
  console.log(`\nConsole errors / failed requests (${unexpected.length}):`);
  for (const problem of [...new Set(unexpected)].slice(0, 30)) console.log(`   ${problem}`);
}

async function main() {
  const executablePath = findBrowser();
  if (!executablePath) {
    console.error("No Chrome, Edge or Chromium found. Set BROWSER_PATH.");
    return 2;
  }

  const session = await Session.open({
    executablePath,
    baseUrl: BASE_URL,
    outputDir: OUTPUT_DIR,
  });
  try {
    await walkJourney(session);
  } catch (error) {
    check("script completed without an exception", false, String(error).slice(0, 400));
    await session.screenshot("zz-failure", { fullPage: false }).catch(() => undefined);
  } finally {
    await deleteAccount(session);
    await session.close();
  }

  printProblems(session.problems);
  console.log(`\n${results.passed} passed, ${results.failed} failed`);
  return results.failed > 0 ? 1 : 0;
}

process.exit(await main());
