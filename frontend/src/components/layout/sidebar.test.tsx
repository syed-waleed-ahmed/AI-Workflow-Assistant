import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { usage, user as account } from "@/test/fixtures";
import { mockApi, renderWithClient } from "@/test/utils";
import { approval } from "@/test/workflow-fixtures";
import { Sidebar } from "./sidebar";

function serve(workflows: boolean, waiting = 0) {
  return mockApi({
    "GET /api/v1/auth/me": { ...account, workflows_enabled: workflows },
    "GET /api/v1/users/me/usage": usage,
    "GET /api/v1/approvals": {
      items: Array.from({ length: waiting }, (_, index) => approval({ id: `a-${index}` })),
      total: waiting,
    },
  });
}

const names = () =>
  within(screen.getByRole("navigation", { name: "Main" }))
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("Sidebar", () => {
  it("lists workflows, runs and approvals in a group of their own, and connections in another", async () => {
    serve(true, 3);
    const { container } = renderWithClient(<Sidebar />);

    // The number is a part of the name, so that it is heard with the link.
    const approvals = await screen.findByRole("link", { name: "Approvals, 3 waiting" });
    expect(approvals).toHaveAttribute("href", "/app/approvals");
    const groups = within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("list");
    expect(
      groups.map((group) =>
        within(group)
          .getAllByRole("link")
          .map((link) => link.getAttribute("href")),
      ),
    ).toEqual([
      ["/app"],
      ["/app/workflows", "/app/runs", "/app/approvals"],
      ["/app/datasets", "/app/analyses", "/app/setups"],
      ["/app/connections"],
      ["/app/usage", "/app/settings"],
    ]);
    expect(screen.getByRole("link", { name: "Connections" })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows no number when nothing waits", async () => {
    const api = serve(true);
    renderWithClient(<Sidebar />);
    const approvals = await screen.findByRole("link", { name: "Approvals" });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/api/v1/approvals")).toBe(true),
    );
    expect(approvals).toHaveTextContent(/^Approvals$/);
  });

  it("has the pages of the analyst alone on a server without workflows", async () => {
    const api = serve(false);
    const { client } = renderWithClient(<Sidebar />);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(names()).toEqual(["Dashboard", "Datasets", "Analyses", "Set-ups", "Usage", "Settings"]);
    expect(screen.getByRole("navigation", { name: "Main" }).querySelectorAll("ul")).toHaveLength(1);
    expect(api.calls.some((call) => call.path === "/api/v1/approvals")).toBe(false);
  });
});
