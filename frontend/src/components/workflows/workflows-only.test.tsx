import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { user as account } from "@/test/fixtures";
import { errorResponse, mockApi, renderWithClient } from "@/test/utils";
import { WorkflowsOnly } from "./workflows-only";

const show = () =>
  renderWithClient(
    <main>
      <WorkflowsOnly>
        <p>The page</p>
      </WorkflowsOnly>
    </main>,
  );

describe("WorkflowsOnly", () => {
  it("shows the page when the server has workflows", async () => {
    mockApi({ "GET /api/v1/auth/me": account });
    show();
    expect(await screen.findByText("The page")).toBeInTheDocument();
  });

  it("says that a server has none, instead of an error", async () => {
    mockApi({ "GET /api/v1/auth/me": { ...account, workflows_enabled: false } });
    const { container } = show();
    expect(
      await screen.findByRole("heading", { name: "Workflows are not available here" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("The page")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the dashboard" })).toHaveAttribute(
      "href",
      "/app",
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("leaves it to the page to report that the server cannot be reached", async () => {
    mockApi({ "GET /api/v1/auth/me": errorResponse(503, "unavailable", "Not available.") });
    show();
    expect(await screen.findByText("The page")).toBeInTheDocument();
  });
});
