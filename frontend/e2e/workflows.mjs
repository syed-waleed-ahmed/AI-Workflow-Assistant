// Browser journey through the workflows, against a running app that has WORKFLOWS_ENABLED=true.
//
//   BASE_URL=http://localhost:3000 BROWSER_PATH=/path/to/chrome npm run e2e:workflows
//
// Registers a throwaway account, loads the sample dataset, makes a workflow from a template,
// looks at it as a canvas, publishes it, looks at its versions, opens the assistant, runs it,
// answers its approval, looks at the diagram of the run, tests a draft that cannot be published
// yet, lets an upload start a run, and saves a set-up for the analyst. No step calls the model
// and no message is sent, so the app needs no key for it. The assistant is asked only on a
// server without a model, to see how the page says that. Screenshots go to e2e/output/. Exits
// non-zero if any check fails.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP, findBrowser, PHONE, Results, Session, sleep } from "./support.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const OUTPUT_DIR = path.resolve(process.env.E2E_OUTPUT ?? path.join(HERE, "output"));
const SAMPLE_NAME = "sample_sales";
const QUALITY_GATE = "Check new data before it is used";
const REVENUE_ALERT = "Alert when monthly revenue drops";
const SETUP = "Monthly review";
const REQUEST = "Stop the run when the data has no rows.";
const ENDED = ["succeeded", "failed", "cancelled"];
const AT_REST = ["waiting", ...ENDED];

const results = new Results();
const check = results.check.bind(results);
const account = {
  name: "Workflow Tester",
  email: `e2e-wf-${Date.now()}@example.com`,
  password: "E2e-browser-pass-42",
};

/** An element by the name and role that a screen reader would say. */
const named = (role, name) => `::-p-aria([name="${name}"][role="${role}"])`;

/** Asks the API again until `done` holds for its answer, and returns the last answer. */
async function until(session, route, done, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let body = null;
  while (Date.now() < deadline) {
    ({ body } = await session.api(route));
    if (body && done(body)) return body;
    await sleep(500);
  }
  return body;
}

/** Waits until the address is that of one thing under `prefix`, and returns its id. */
async function idInAddress(session, prefix) {
  await session.page.waitForFunction(
    (start) => new RegExp(`^${start}/[0-9a-f-]{36}$`).test(location.pathname),
    { timeout: 30_000 },
    prefix,
  );
  return session.pathname.split("/").pop();
}

const statuses = (run) => Object.fromEntries(run.steps.map((step) => [step.step_id, step.status]));
const stepOf = (run, id) => run.steps.find((step) => step.step_id === id);

async function register(session) {
  await session.open("/register");
  await session.page.type('input[name="name"]', account.name);
  await session.page.type('input[name="email"]', account.email);
  await session.page.type('input[name="password"]', account.password);
  await session.submitForm();
  check("registration lands on the dashboard", session.pathname === "/app", session.url);
  const { status } = await session.api("/workflows");
  check("workflows are switched on in this app", status === 200, `GET /workflows gave ${status}`);
  return status === 200;
}

/** Loads the bundled sample with the button that the templates point to. */
async function loadSample(session, expected) {
  await session.open("/app/datasets");
  await session.clickText("Upload");
  await session.page.locator(named("button", "Try the sample dataset")).click();
  const list = await until(session, "/datasets", (body) => body.total === expected, 90_000);
  check(
    `the sample is dataset number ${expected}`,
    list?.total === expected,
    `total ${list?.total}`,
  );
  const names = (list?.items ?? []).map((dataset) => dataset.name);
  check(
    `it is named "${SAMPLE_NAME}", the name that the templates look for`,
    names.length > 0 && names.every((name) => name === SAMPLE_NAME),
    names.join(", "),
  );
}

/** Makes a workflow from a template in the dialog, and returns its id. */
async function startFromTemplate(session, template, shot) {
  await session.open("/app/workflows");
  await session.page.locator(named("button", "New workflow")).click();
  await session.page.locator(named("radio", template)).click();
  const name = await session.page.$eval("#workflow-name", (input) => input.value);
  check(`choosing "${template}" suggests its name`, name === template, name);
  if (shot) await session.screenshot(shot, { fullPage: false });
  await session.page.locator(named("button", "Create")).click();
  const id = await idInAddress(session, "/app/workflows");
  await session.page.waitForSelector(named("button", "Publish"), { timeout: 30_000 });
  return id;
}

/** How many boxes of a canvas are cut off by its frame. */
function boxesOutsideTheFrame(session) {
  return session.page.evaluate(() => {
    const frame = document.querySelector(".react-flow").getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")].filter((node) => {
      const box = node.getBoundingClientRect();
      return (
        box.left < frame.left ||
        box.right > frame.right ||
        box.top < frame.top ||
        box.bottom > frame.bottom
      );
    }).length;
  });
}

/** The builder shows the same steps as boxes and lines, and a box leads to the settings of its step. */
async function lookAtTheCanvas(session, workflow) {
  const steps = workflow.definition.steps;
  await session.page.locator(named("button", "Canvas")).click();
  await session.page.waitForSelector(named("region", `Steps of ${workflow.name}`), {
    timeout: 30_000,
  });
  await session.page.waitForSelector(".react-flow__node", { timeout: 30_000 });
  await sleep(800); // the picture is fitted into its frame
  const boxes = await session.count(".react-flow__node");
  const lines = await session.count(".react-flow__edge");
  const connections = steps.reduce((sum, step) => sum + (step.needs ?? []).length, 0);
  check(
    "the canvas draws a box for every step and a line for every connection",
    boxes === steps.length && lines === connections,
    `${boxes} boxes for ${steps.length} steps, ${lines} lines for ${connections} connections`,
  );
  const outside = await boxesOutsideTheFrame(session);
  check("every box of the canvas is inside its frame", outside === 0, `${outside} cut off`);

  const last = steps.at(-1);
  await session.page.locator(`.react-flow__node[data-id="${last.id}"]`).click();
  const shown = await session.page
    .waitForSelector(named("heading", last.name), { timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  check("choosing a box shows the settings of its step", shown, last.name);
  await session.screenshot("w02b-builder-canvas", { fullPage: false });

  await session.page.locator(named("button", "List")).click();
  await session.page.waitForSelector(named("region", "Steps"), { timeout: 10_000 });
}

/** The page of a run draws its steps beside the list, each with how it went. */
async function lookAtTheDiagram(session, run) {
  await session.page.locator(named("button", "Diagram")).click();
  await session.page.waitForSelector(named("region", "Diagram of the steps"), { timeout: 30_000 });
  await session.page.waitForSelector(".react-flow__node", { timeout: 30_000 });
  await sleep(800);
  const drawn = await session.page.$$eval(".react-flow__node", (nodes) =>
    nodes.map((node) => node.innerText.replace(/\s+/g, " ")),
  );
  check(
    "the diagram of the run shows every step with how it went",
    drawn.length === run.steps.length && drawn.every((text) => /Done|Approved|Skipped/.test(text)),
    drawn.join(" | "),
  );
  const outside = await boxesOutsideTheFrame(session);
  check("every box of the diagram is inside its frame", outside === 0, `${outside} cut off`);
  await session.screenshot("w05b-run-diagram", { fullPage: false });

  const step = stepOf(run, "by_region");
  await session.page.locator('.react-flow__node[data-id="by_region"]').click();
  const focused = await session.page.evaluate(() => document.activeElement?.textContent ?? "");
  check("choosing a box goes to that step in the list", focused === step?.name, focused);
  await session.page.locator(named("button", "Diagram")).click();
}

/** Waits until a dialog has faded in, so that a picture shows it as a person sees it. */
function fadedIn(session, selector) {
  return session.page.waitForFunction(
    (target) => {
      const dialog = document.querySelector(target);
      return dialog?.getAnimations().every((animation) => animation.playState === "finished");
    },
    { timeout: 5_000 },
    selector,
  );
}

/** The dialog of the published versions: version 1 with its steps, which the draft still has. */
async function lookAtTheVersions(session, workflow) {
  const dialog = '[role="dialog"]';
  await session.page.locator(named("button", "Versions")).click();
  await session.page.waitForSelector(`${dialog} ol li`, { visible: true, timeout: 15_000 });
  const shown = await session.count(`${dialog} ol li`);
  const text = await session.page.$eval(dialog, (element) => element.textContent);
  check(
    "the versions dialog lists the steps of version 1, which the draft still has",
    shown === workflow.definition.steps.length &&
      text.includes("Steps of version 1") &&
      text.includes("The draft has these steps as they are here."),
    `${shown} steps`,
  );
  await fadedIn(session, dialog);
  await session.screenshot("w02b-versions", { fullPage: false });
  await session.page.keyboard.press("Escape");
  await session.page.waitForFunction(
    (selector) => document.querySelector(selector) === null,
    {},
    dialog,
  );
}

/** Whether the server has a model. Asked from here: without one the page would see a 503. */
async function hasAModel() {
  try {
    const response = await fetch(`${BASE_URL}/api/v1/ready`);
    return (await response.json())?.checks?.llm !== "not_configured";
  } catch {
    return true; // Not known, so nothing is asked.
  }
}

/**
 * The panel of the assistant: what it says before a request, and an example that is written into
 * the field. On a server without a model one request is sent, and the page has to say in words
 * why no answer came.
 */
async function lookAtTheAssistant(session, workflow) {
  const dialog = '[role="dialog"]';
  const route = `/workflows/${workflow.id}/assistant`;
  const panelHas = (text, timeout = 15_000) =>
    session.page.waitForFunction(
      (selector, part) => document.querySelector(selector)?.textContent.includes(part),
      { timeout },
      dialog,
      text,
    );
  const panelText = () => session.page.$eval(dialog, (element) => element.textContent);
  const left = (text) => Number(/(\d+) of \d+ requests left in 24 hours\./.exec(text)?.[1] ?? NaN);

  await session.page.locator(named("button", "Assistant")).click();
  await session.page.waitForSelector(`${dialog} textarea`, { visible: true, timeout: 15_000 });
  await panelHas("requests left in 24 hours.");
  const opened = await panelText();
  check(
    "the assistant says how many requests are left and what goes to the model",
    left(opened) > 0 && opened.includes("Rows of your data are not sent."),
    `${left(opened)} left`,
  );

  await session.clickText(REQUEST, `${dialog} button`);
  const written = await session.page.$eval(`${dialog} textarea`, (field) => field.value);
  const sent = (await session.api(route)).body;
  check(
    "an example is written into the field and not sent",
    written === REQUEST && sent?.items?.length === 0,
    `${sent?.items?.length} requests`,
  );
  await fadedIn(session, dialog);
  await session.screenshot("w02c-assistant", { fullPage: false });

  // Only the size changes: a viewport that also becomes a touch screen would load the page again.
  await session.page.setViewport({ ...DESKTOP, width: PHONE.width, height: PHONE.height });
  const phone = await session.page.$eval(dialog, (panel) => {
    const { left: start, right: end } = panel.getBoundingClientRect();
    const wide = [...panel.querySelectorAll("*")]
      .filter((part) => !part.closest(".sr-only"))
      .filter((part) => part.getBoundingClientRect().right > end + 1);
    const ask = panel.querySelector("button[type=submit]").getBoundingClientRect();
    return {
      fits: start >= 0 && end <= window.innerWidth + 1 && wide.length === 0,
      reachable: ask.bottom <= window.innerHeight,
      detail: `${Math.round(end - start)}px of ${window.innerWidth}px, ${wide.length} parts too wide`,
    };
  });
  check(
    "the assistant fits a phone, with Ask in view",
    phone.fits && phone.reachable,
    phone.detail,
  );
  await session.screenshot("w02e-assistant-phone", { fullPage: false });
  await session.page.setViewport(DESKTOP);

  if (await hasAModel()) {
    console.log("  NOTE  the server has a model, so no request is sent to the assistant");
  } else {
    await session.clickText("Ask", `${dialog} button[type=submit]`);
    const asked = await until(session, route, (body) => body.items?.[0]?.status === "failed");
    await panelHas("Remove this request");
    const failed = await panelText();
    check(
      "without a model the request fails with a sentence for a person",
      asked?.items?.[0]?.error?.startsWith("The AI model is not set up on this server") &&
        failed.includes(asked.items[0].error) &&
        !failed.includes("GROQ"),
      asked?.items?.[0]?.error ?? asked?.items?.[0]?.status,
    );
    await session.screenshot("w02d-assistant-no-model", { fullPage: false });
    await session.clickText("Remove this request", `${dialog} button`);
    const emptied = await until(session, route, (body) => body.items?.length === 0, 15_000);
    await panelHas("For example");
    const after = await panelText();
    check(
      "a removed request leaves the conversation and stays counted",
      emptied?.items?.length === 0 && left(after) === left(opened) - 1,
      `${emptied?.items?.length} requests, ${left(after)} left`,
    );
  }

  await session.page.keyboard.press("Escape");
  await session.page.waitForFunction(
    (selector) => document.querySelector(selector) === null,
    {},
    dialog,
  );
}

async function runTheQualityGate(session) {
  const id = await startFromTemplate(session, QUALITY_GATE, "w01-new-workflow");
  let workflow = (await session.api(`/workflows/${id}`)).body;
  check(
    "the template arrives whole and without a problem",
    workflow.definition.steps.length === 5 && (workflow.problems.errors ?? []).length === 0,
    JSON.stringify(workflow.problems).slice(0, 200),
  );
  await sleep(600);
  await session.screenshot("w02-builder");
  await lookAtTheCanvas(session, workflow);

  await session.page.locator(named("button", "Publish")).click();
  workflow = await until(session, `/workflows/${id}`, (body) => body.published_version === 1);
  check("publishing stores version 1", workflow?.published_version === 1);
  await lookAtTheVersions(session, workflow);
  await lookAtTheAssistant(session, workflow);
  await session.page.locator(named("button", "Run")).click();
  const runId = await idInAddress(session, "/app/runs");

  let run = await until(session, `/runs/${runId}`, (body) => AT_REST.includes(body.status));
  const quality = stepOf(run, "quality")?.output?.values ?? {};
  check(
    "the run stops at the approval, because the sample has rows with a gap",
    run?.status === "waiting" &&
      statuses(run).decide === "waiting" &&
      quality.rows_with_missing > 0,
    JSON.stringify(statuses(run ?? { steps: [] })),
  );
  await sleep(2500); // the page asks every few seconds
  const question = `Rows with a missing value: ${quality.rows_with_missing} of ${quality.rows}`;
  let text = await session.text();
  check(
    "the run page shows the question with the computed figures",
    text.includes(question),
    question,
  );
  await session.screenshot("w03-run-waiting");

  await session.open("/app/approvals", 500);
  text = await session.text();
  check("the approvals page lists it", text.includes(question) && text.includes(QUALITY_GATE));
  await session.screenshot("w04-approvals", { fullPage: false });
  await session.page.locator('button[aria-label^="Approve: "]').click();
  run = await until(session, `/runs/${runId}`, (body) => ENDED.includes(body.status));
  const after = statuses(run ?? { steps: [] });
  check(
    "after the approval the run finishes and the totals are computed",
    run?.status === "succeeded" && after.decide === "succeeded" && after.by_region === "succeeded",
    JSON.stringify(after),
  );
  const regions = stepOf(run, "by_region")?.output?.table?.rows?.length ?? 0;
  check("the last step holds one row per region", regions === 4, `${regions} rows`);

  await session.open(`/app/runs/${runId}`, 800);
  text = await session.text();
  check(
    "the finished run says so and says who approved",
    text.includes("Completed") && text.includes(`Approved by ${account.name}`),
    text.slice(0, 200),
  );
  await session.screenshot("w05-run-completed");
  await lookAtTheDiagram(session, run);
  return { id, runId };
}

/** A draft that lacks its connection: it cannot be published, and a test of it sends nothing. */
async function testTheAlert(session) {
  const id = await startFromTemplate(session, REVENUE_ALERT);
  const problem = "Choose the Slack connection of 'Send the alert'.";
  let workflow = (await session.api(`/workflows/${id}`)).body;
  const messages = (workflow.problems.errors ?? []).map((error) => error.message);
  check(
    "the API names what is left to set",
    messages.length === 1 && messages[0] === problem,
    messages.join(" | "),
  );

  await session.page.locator(named("button", "Publish")).click();
  await sleep(1500);
  workflow = (await session.api(`/workflows/${id}`)).body;
  const text = await session.text();
  check(
    "publishing is refused with that sentence on the page",
    workflow.published_version === null && text.includes(problem),
  );
  await session.screenshot("w06-builder-problem");

  await session.page.locator(named("button", "Test")).click();
  const runId = await idInAddress(session, "/app/runs");
  let run = await until(session, `/runs/${runId}`, (body) => AT_REST.includes(body.status));
  const months = stepOf(run, "by_month")?.output?.table;
  const last = months?.last_row ?? months?.rows?.at(-1) ?? [];
  const changePct = last[months?.columns?.indexOf("change_pct") ?? -1];
  const branch = stepOf(run, "big_drop")?.output?.branch;
  check(
    "the test computes the months and decides on the last change",
    run?.is_test === true &&
      typeof changePct === "number" &&
      branch === (changePct < -10 ? "yes" : "no"),
    `change ${changePct}, branch ${branch}`,
  );
  if (run?.status === "waiting") {
    await sleep(2500);
    await session.page.locator('button[aria-label^="Approve: "]').click();
    run = await until(session, `/runs/${runId}`, (body) => ENDED.includes(body.status));
  }
  const alert = stepOf(run ?? { steps: [] }, "alert");
  check(
    "the test ends without sending anything",
    run?.status === "succeeded" && (alert?.delivery ?? null) === null,
    `${run?.status}, alert ${alert?.status}`,
  );
  await session.open(`/app/runs/${runId}`, 800);
  await session.screenshot("w07-test-run");
  return id;
}

/** An upload with the right name starts the published version by itself. */
async function letAnUploadStartARun(session, workflowId) {
  await session.open(`/app/workflows/${workflowId}`);
  await session.page.locator('button[aria-label^="Triggers"]').click();
  await session.page.locator(named("button", "Add a trigger")).click();
  await session.page.locator(named("radio", "The upload of a dataset")).click();
  // The field offers the names of the datasets that exist, which makes it a combobox.
  const field = named("combobox", "Name of the dataset");
  const name = await session.page.waitForSelector(field);
  const suggested = await name.evaluate((input) => input.value);
  check(
    "the form suggests the name that the first step looks for",
    suggested === SAMPLE_NAME,
    suggested,
  );
  if (suggested !== SAMPLE_NAME) await session.page.locator(field).fill(SAMPLE_NAME);
  await session.screenshot("w08-trigger", { fullPage: false });
  await session.page.locator(named("button", "Add trigger")).click();
  const triggers = await until(
    session,
    `/workflows/${workflowId}/triggers`,
    (body) => body.items?.length === 1,
    20_000,
  );
  check(
    "the trigger is stored and switched on",
    triggers?.items?.[0]?.kind === "dataset" && triggers.items[0].enabled === true,
    JSON.stringify(triggers?.items?.[0] ?? null).slice(0, 200),
  );

  await loadSample(session, 2);
  const runs = await until(
    session,
    `/runs?workflow_id=${workflowId}`,
    (body) => body.total === 2 && AT_REST.includes(body.items[0].status),
    60_000,
  );
  const started = runs?.items?.[0];
  check(
    "the second upload started a run of the published version",
    runs?.total === 2 && started?.trigger === "dataset" && started?.version === 1,
    JSON.stringify(started ?? null).slice(0, 200),
  );
  if (!started) return;

  await session.open(`/app/runs/${started.id}`, 1500);
  await session.page.locator('button[aria-label^="Reject: "]').click();
  const run = await until(session, `/runs/${started.id}`, (body) => ENDED.includes(body.status));
  const after = statuses(run ?? { steps: [] });
  check(
    "a rejection ends the run without the totals",
    run?.status === "cancelled" && after.decide === "cancelled" && after.by_region === "skipped",
    `${run?.status} ${JSON.stringify(after)}`,
  );
  await sleep(1500);
  await session.screenshot("w09-run-rejected");
}

async function visitTheLists(session, { id, runId }) {
  await session.open("/app/runs", 600);
  let text = await session.text();
  check("the list of runs names the workflow", text.includes(QUALITY_GATE));
  await session.screenshot("w10-runs", { fullPage: false });
  await session.open("/app/workflows", 600);
  text = await session.text();
  check(
    "the list of workflows shows the version and the draft",
    text.includes("Version 1") && text.includes("Draft") && text.includes(REVENUE_ALERT),
  );
  await session.screenshot("w11-workflows", { fullPage: false });

  await session.page.setViewport(PHONE);
  for (const [route, shot] of [
    [`/app/workflows/${id}`, "w12-builder-phone"],
    [`/app/runs/${runId}`, "w13-run-phone"],
    ["/app/workflows", "w14-workflows-phone"],
  ]) {
    await session.open(route, 800);
    const overflow = await session.horizontalOverflow();
    check(
      `${route.split("/").slice(0, 3).join("/")} fits a phone`,
      overflow <= 0,
      `${overflow}px wider`,
    );
    await session.screenshot(shot, { fullPage: false });
  }
  await session.page.setViewport(DESKTOP);
}

/** Saves a set-up for the analyst in its dialog, and finds it where an analysis is started. */
async function saveASetup(session) {
  const dialog = '[role="dialog"]';
  await session.open("/app/setups", 600);
  await session.clickText("New set-up", "button");
  await session.page.waitForSelector(`${dialog} textarea`, { visible: true });
  await session.page.type(`${dialog} input`, SETUP);
  await session.page.type(
    `${dialog} textarea`,
    "Revenue means the column revenue. Write for a sales manager.",
  );
  await session.screenshot("w15-set-up", { fullPage: false });
  await session.clickText("Create set-up", "button");
  const saved = await until(session, "/setups", (list) => list.total === 1, 15_000);
  check(
    "a set-up is saved from its dialog",
    saved?.items?.[0]?.name === SETUP,
    `total ${saved?.total}`,
  );

  await session.open("/app/analyses/new", 600);
  const offered = await session.page.$$eval("#analysis-setup option", (options) =>
    options.map((option) => option.textContent),
  );
  check("it is offered where an analysis is started", offered.includes(SETUP), offered.join(", "));

  await session.page.setViewport(PHONE);
  await session.open("/app/setups", 800);
  const overflow = await session.horizontalOverflow();
  const listed = (await session.text()).includes(SETUP);
  check("/app/setups lists it and fits a phone", listed && overflow <= 0, `${overflow}px wider`);
  await session.screenshot("w16-set-ups-phone", { fullPage: false });
  await session.page.setViewport(DESKTOP);
}

async function deleteAccount(session) {
  const { status } = await session.api("/users/me/delete", {
    method: "POST",
    body: JSON.stringify({ password: account.password }),
  });
  check("the account and its data are deleted", status === 204, `status ${status}`);
}

function printProblems(problems) {
  const unexpected = [...new Set(problems)];
  console.log(`\nConsole errors / failed requests (${unexpected.length}):`);
  for (const problem of unexpected.slice(0, 30)) console.log(`   ${problem}`);
  check("no error in the console and no failed request", unexpected.length === 0);
}

async function main() {
  const executablePath = findBrowser();
  if (!executablePath) {
    console.error("No Chrome, Edge or Chromium found. Set BROWSER_PATH.");
    return 2;
  }
  const session = await Session.open({ executablePath, baseUrl: BASE_URL, outputDir: OUTPUT_DIR });
  let registered = false;
  try {
    registered = await register(session);
    if (registered) {
      await loadSample(session, 1);
      const gate = await runTheQualityGate(session);
      await testTheAlert(session);
      await letAnUploadStartARun(session, gate.id);
      await visitTheLists(session, gate);
      await saveASetup(session);
    }
  } catch (error) {
    check("script completed without an exception", false, String(error).slice(0, 400));
    await session.screenshot("zz-failure", { fullPage: false }).catch(() => undefined);
  } finally {
    await deleteAccount(session).catch(() => undefined);
    await session.close();
  }
  printProblems(session.problems);
  console.log(`\n${results.passed} passed, ${results.failed} failed`);
  return results.failed > 0 ? 1 : 0;
}

process.exit(await main());
