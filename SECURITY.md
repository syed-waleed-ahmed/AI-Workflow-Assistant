# Security policy

## Reporting a vulnerability

**Please do not report a vulnerability in a public issue.** Use GitHub's private reporting:
[report a vulnerability](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/security/advisories/new).
Only the maintainer can see the report.

A good report says

- what is affected: a route, a page, a module or the live app, with the version or commit;
- how to reproduce it, with accounts and data that you created;
- what an attacker could do with it.

You can expect an answer within a few days.

## Supported versions

The live app runs the latest version, and only that version gets fixes.

## Scope

**In scope:** the code in this repository, and the live app at
<https://ai-workflow-assistant-app.vercel.app> with its API at
<https://ai-workflow-assistant-api.onrender.com>. For example:

- access to the datasets, analyses, reports, workflows or connections of another account;
- a way around signing in, the CSRF check or a limit;
- a file, a text in a dataset or a reply of the model that runs code, or reaches the network or another
  account;
- a connection that leads to an address that is not public;
- a run that is started with a forged request to a webhook;
- sign-in details or other secrets in an answer, a log or an export.

**Out of scope:**

- load tests and denial of service against the live app;
- a wrong or misleading sentence in a report. Please open an ordinary issue;
- vulnerabilities in Groq, Render, Supabase, Vercel or GitHub. Report them there;
- what the threat model lists under [residual risks](docs/threat-model.md#residual-risks).

## Testing the live app

Use only accounts and data that you created, and do not upload personal data. The app runs on small free
plans with a daily allowance that all users share, so use your own copy for scanners and many requests.
The [README](README.md) explains how to run one.

## How the app is protected

The [threat model](docs/threat-model.md) lists what is untrusted, the controls with their tests, what is
sent to the model provider, and the risks that remain. It also has a
[checklist for operators](docs/threat-model.md#checklist-for-operators).
