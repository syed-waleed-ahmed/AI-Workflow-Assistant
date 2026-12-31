import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { usage } from "@/test/fixtures";
import { mockApi, renderWithClient } from "@/test/utils";
import { UsageMeters } from "./usage-meters";

const MEGABYTE = 1024 * 1024;

describe("UsageMeters", () => {
  it("says how much of the storage the runs of workflows take", async () => {
    mockApi({
      "GET /api/v1/users/me/usage": {
        ...usage,
        storage_used_bytes: 8 * MEGABYTE,
        storage_used_by_runs_bytes: 3 * MEGABYTE,
      },
    });
    const { container } = renderWithClient(<UsageMeters />);

    expect(await screen.findByRole("progressbar", { name: /^Storage: 8/ })).toBeInTheDocument();
    expect(
      screen.getByText(/^3(\.0)? MB of this is data from runs of your workflows\. Deleting a run/),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it("says nothing about runs that hold no data", async () => {
    mockApi({ "GET /api/v1/users/me/usage": usage });
    renderWithClient(<UsageMeters />);

    expect(await screen.findByRole("progressbar", { name: /^Storage: 5/ })).toBeInTheDocument();
    expect(screen.queryByText(/runs of your workflows/)).not.toBeInTheDocument();
  });
});
