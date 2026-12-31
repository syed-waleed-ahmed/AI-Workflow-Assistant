import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { axe } from "@/test/axe";
import type { ReportContent } from "@/lib/api/types";
import { earlierReport, sampleReport } from "@/test/fixtures";
import { ReportView } from "./report-view";
import { verificationSummary } from "./verification-badge";

describe("ReportView with the sample report", () => {
  it("shows the title, question, summary and the verification result", () => {
    render(<ReportView report={sampleReport} />);

    expect(screen.getByRole("heading", { level: 2, name: sampleReport.title })).toBeInTheDocument();
    expect(screen.getByText(sampleReport.question)).toBeInTheDocument();
    expect(screen.getByText(sampleReport.executive_summary)).toBeInTheDocument();
    expect(screen.getByText("35 figures agree with the computed results")).toBeInTheDocument();
    expect(screen.getByText("2,400 rows × 11 columns")).toBeInTheDocument();
    expect(screen.getByText("openai/gpt-oss-120b")).toBeInTheDocument();
  });

  it("renders every key metric with its value exactly as reported", () => {
    render(<ReportView report={sampleReport} />);

    const region = within(screen.getByRole("region", { name: "Key metrics" }));
    for (const metric of sampleReport.key_metrics) {
      const card = region.getByText(metric.label).closest("li")!;
      expect(within(card).getByText(metric.value)).toBeInTheDocument();
      for (const id of metric.evidence_ids) {
        expect(
          within(card).getByRole("button", { name: `Show evidence ${id}` }),
        ).toBeInTheDocument();
      }
      expect(within(card).getByText("Agrees with the computed result")).toBeInTheDocument();
    }
  });

  it("renders findings with significance badges and recommendations with priority", () => {
    render(<ReportView report={sampleReport} />);

    const findings = screen.getByRole("region", { name: /^Findings/ });
    for (const finding of sampleReport.findings) {
      expect(within(findings).getByRole("heading", { name: finding.title })).toBeInTheDocument();
    }
    const high = sampleReport.findings.filter((finding) => finding.significance === "high").length;
    expect(within(findings).getAllByText("high significance")).toHaveLength(high);

    const recommendations = screen.getByRole("region", { name: /^Recommendations/ });
    expect(
      within(recommendations).getByText(sampleReport.recommendations[0]!.action),
    ).toBeInTheDocument();
    expect(within(recommendations).getAllByText("high priority")).toHaveLength(
      sampleReport.recommendations.filter((item) => item.priority === "high").length,
    );
    expect(screen.getByRole("region", { name: "Limitations" })).toHaveTextContent(
      sampleReport.limitations[0]!,
    );
    expect(screen.getByRole("region", { name: "Data quality" })).toHaveTextContent(
      sampleReport.data_quality[0]!,
    );
  });

  it("renders a chart for every visualization, each linked to its evidence", () => {
    render(<ReportView report={sampleReport} />);

    const charts = screen.getByRole("region", { name: "Charts" });
    expect(within(charts).getAllByRole("figure")).toHaveLength(sampleReport.visualizations.length);
    expect(within(charts).getByRole("button", { name: "Show evidence E4" })).toBeInTheDocument();
  });

  it("opens the cited evidence record when a chip is clicked", async () => {
    const user = userEvent.setup();
    render(<ReportView report={sampleReport} />);

    const trigger = screen.getByRole("button", { name: /^E2/ });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const e2 = sampleReport.methodology.find((record) => record.id === "E2")!;
    expect(screen.getByText(e2.summary)).not.toBeVisible();

    const metric = screen.getByText("Revenue change pct, LATAM").closest("li")!;
    await user.click(within(metric).getByRole("button", { name: "Show evidence E2" }));

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(e2.summary)).toBeVisible();
    const table = within(screen.getByRole("region", { name: "E2 data table" })).getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(e2.table!.columns);
    expect(within(table).getByText("-116,854.84")).toBeInTheDocument();
    // Other records stay closed.
    expect(screen.getByRole("button", { name: /^E1/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("shows the tool, its arguments and notes inside an evidence record", async () => {
    const user = userEvent.setup();
    render(<ReportView report={sampleReport} />);

    await user.click(screen.getByRole("button", { name: /^E2/ }));

    const panel = screen.getByRole("region", { name: /^E2\s*Comparing/ });
    const e2 = sampleReport.methodology.find((record) => record.id === "E2")!;
    expect(within(panel).getByText(e2.notes![0]!)).toBeVisible();
    expect(within(panel).getByText(/"date_column": "order_date"/)).toBeVisible();
    expect(within(panel).getByText("-33.2")).toBeVisible();
    expect(within(panel).getAllByRole("row")).toHaveLength(e2.table!.rows.length + 1);
  });

  it("expands and collapses all evidence at once", async () => {
    const user = userEvent.setup();
    render(<ReportView report={sampleReport} />);

    await user.click(screen.getByRole("button", { name: "Expand all" }));
    for (const record of sampleReport.methodology) {
      expect(screen.getByRole("button", { name: new RegExp(`^${record.id}`) })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    }
    await user.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.getByRole("button", { name: /^E1/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("downloads an evidence table as CSV through the provided handler", async () => {
    const user = userEvent.setup();
    const onDownloadTable = vi.fn().mockResolvedValue("table.csv");
    render(<ReportView report={sampleReport} onDownloadTable={onDownloadTable} />);

    await user.click(screen.getByRole("button", { name: /^E3/ }));
    await user.click(screen.getByRole("button", { name: "Download the E3 table as CSV" }));

    expect(onDownloadTable).toHaveBeenCalledWith("E3");
  });

  it("offers no CSV download when the report is not stored (the public example)", async () => {
    const user = userEvent.setup();
    render(<ReportView report={sampleReport} />);
    await user.click(screen.getByRole("button", { name: /^E3/ }));
    expect(screen.queryByRole("button", { name: /Download the E3 table/ })).not.toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = render(
      <main>
        <h1>Report</h1>
        <ReportView report={sampleReport} />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("ReportView with figures that were not confirmed", () => {
  const [first, second, ...others] = sampleReport.key_metrics;
  const doubtful: ReportContent = {
    ...sampleReport,
    key_metrics: [
      { ...first!, check: "mismatch" },
      { ...second!, check: "not_checked" },
      ...others,
    ],
    verification: {
      status: "partially_verified",
      numbers_checked: 19,
      unverified_numbers: ["12.5%"],
      figures: [
        {
          text: "12.5%",
          place: "findings[0].detail",
          result: "mismatch",
          evidence_id: "E2",
          reason: "E2 gives a decrease here",
        },
        {
          text: "3,400",
          place: "executive_summary",
          result: "not_checked",
          evidence_id: null,
          reason: "no cited result has this value",
        },
        {
          text: "42.17%",
          place: "findings[0].detail",
          result: "checked",
          evidence_id: "E1",
          reason: null,
        },
      ],
      notes: [],
    },
  };

  it("names each figure that does not agree, where it stands and why", () => {
    render(<ReportView report={doubtful} />);

    const summary = screen.getByText("1 of 19 figures does not agree with the computed results");
    const [wrong] = within(summary.parentElement!).getAllByRole("listitem");
    expect(wrong).toHaveTextContent("12.5% in finding 1: E2 gives a decrease here");
    expect(screen.queryByText(/figures agree with/)).not.toBeInTheDocument();
  });

  it("offers the figures that could not be checked, without counting them as wrong", async () => {
    const user = userEvent.setup();
    render(<ReportView report={doubtful} />);

    const unchecked = screen.getByText("3,400").closest("li")!;
    expect(unchecked).not.toBeVisible();
    await user.click(screen.getByText("1 figure not checked"));
    expect(unchecked).toBeVisible();
    expect(unchecked).toHaveTextContent("3,400 in summary: no cited result has this value");
  });

  it("marks every key metric with its own result", () => {
    render(<ReportView report={doubtful} />);

    const region = within(screen.getByRole("region", { name: "Key metrics" }));
    const row = (label: string) => within(region.getByText(label).closest("li")!);
    expect(
      row(first!.label).getByText("Does not agree with the computed result"),
    ).toBeInTheDocument();
    expect(row(second!.label).getByText("Not checked")).toBeInTheDocument();
    expect(row(others[0]!.label).getByText("Agrees with the computed result")).toBeInTheDocument();
  });

  it("has no detectable accessibility violations", async () => {
    const { container } = render(
      <main>
        <h1>Report</h1>
        <ReportView report={doubtful} />
      </main>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("ReportView with a report from version 1.2.7", () => {
  it("puts no tick on a figure, because none has a result of its own", () => {
    render(<ReportView report={earlierReport} />);

    const region = within(screen.getByRole("region", { name: "Key metrics" }));
    expect(region.getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(region.queryByText("Agrees with the computed result")).not.toBeInTheDocument();
    expect(screen.getByText("16 figures compared with the computed values")).toBeInTheDocument();
  });

  it("lists the figures that matched nothing", () => {
    const verification = {
      status: "partially_verified" as const,
      numbers_checked: 19,
      unverified_numbers: ["12.5%", "3,400"],
      notes: [],
    };
    render(<ReportView report={{ ...earlierReport, verification }} />);

    expect(screen.getByText("2 of 19 figures matched no computed value")).toBeInTheDocument();
    expect(screen.getByText("12.5%, 3,400")).toBeInTheDocument();
  });
});

describe("ReportView edge cases", () => {
  it("renders anomalies, and shows a citation without a record as plain text rather than a dead button", () => {
    const anomaly = {
      title: "Revenue spike in March",
      detail: "One week accounts for most of the month.",
      evidence_ids: ["E2", "E9"],
    };
    render(<ReportView report={{ ...sampleReport, anomalies: [anomaly] }} />);

    const anomalies = screen.getByRole("region", { name: /^Anomalies/ });
    expect(
      within(anomalies).getByRole("heading", { name: "Revenue spike in March" }),
    ).toBeInTheDocument();
    expect(within(anomalies).getByRole("button", { name: "Show evidence E2" })).toBeInTheDocument();
    expect(
      within(anomalies).queryByRole("button", { name: "Show evidence E9" }),
    ).not.toBeInTheDocument();
    expect(within(anomalies).getByText("E9")).toBeInTheDocument();
  });

  it("omits sections the report has no content for", () => {
    render(<ReportView report={{ ...sampleReport, anomalies: [] }} />);
    expect(screen.queryByRole("region", { name: /^Anomalies/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Set-up")).not.toBeInTheDocument();
    expect(screen.queryByText("What the set-up told the analyst")).not.toBeInTheDocument();
  });

  it("names the set-up of the analysis, and shows on request what it told the analyst", async () => {
    const user = userEvent.setup();
    const setup = {
      name: "Monthly review",
      instructions: "Revenue means the column net_amount.\nWrite for a sales manager.",
      tools: ["aggregate", "time_series"],
      max_rounds: 2,
      max_tool_calls: null,
    };
    const { container } = render(<ReportView report={{ ...sampleReport, setup }} />);

    const name = screen.getByText("Set-up", { selector: "dt" }).nextElementSibling;
    expect(name).toHaveTextContent("Monthly review");
    const told = screen.getByText(/Revenue means the column net_amount\./);
    expect(told).not.toBeVisible();

    await user.click(screen.getByText("What the set-up told the analyst"));
    expect(told).toBeVisible();
    expect(told).toHaveTextContent("Write for a sales manager.");
    expect(screen.getByText("It was limited to 2 tools · 2 rounds.")).toBeVisible();
    expect(
      screen.getByText(
        "The figures were computed and checked in the same way as without a set-up.",
      ),
    ).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("offers nothing to open for a set-up that only has a name", () => {
    const setup = {
      name: "Plain",
      instructions: "",
      tools: null,
      max_rounds: null,
      max_tool_calls: null,
    };
    render(<ReportView report={{ ...sampleReport, setup }} />);
    expect(screen.getByText("Set-up", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "Plain",
    );
    expect(screen.queryByText("What the set-up told the analyst")).not.toBeInTheDocument();
  });

  it.each([
    [[], 0, "No figure needed checking"],
    [["checked"], 1, "1 figure agrees with the computed results"],
    [["checked", "not_checked"], 1, "1 figure agrees with the computed results"],
    [["checked", "checked"], 2, "2 figures agree with the computed results"],
    [["not_checked"], 0, "No figure could be compared with the computed results"],
    [["mismatch", "checked"], 2, "1 of 2 figures does not agree with the computed results"],
    [["mismatch", "mismatch"], 2, "2 of 2 figures do not agree with the computed results"],
  ] as const)("words the results %j", (results, compared, text) => {
    const summary = verificationSummary({
      status: "verified",
      numbers_checked: compared,
      figures: results.map((result) => ({ text: "4", place: "title", result, reason: null })),
    });
    expect(summary).toBe(text);
  });
});
