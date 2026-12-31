import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { analysisSummary, datasetSummary, user as account } from "@/test/fixtures";
import { router } from "@/test/next-navigation";
import { mockApi, renderWithClient } from "@/test/utils";
import { CommandMenu } from "./command-menu";

function mockLists(workflows = true) {
  return mockApi({
    "GET /api/v1/auth/me": { ...account, workflows_enabled: workflows },
    "GET /api/v1/analyses": {
      items: [analysisSummary({ id: "a-1", title: "Revenue growth by region" })],
      total: 1,
    },
    "GET /api/v1/datasets": { items: [datasetSummary], total: 1 },
  });
}

describe("CommandMenu", () => {
  it("opens with Ctrl+K and jumps to a page", async () => {
    const user = userEvent.setup();
    mockLists();
    renderWithClient(<CommandMenu />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("{Control>}k{/Control}");

    const dialog = await screen.findByRole("dialog", { name: "Search and commands" });
    // A partial name ranks the pages whose names start with it first ("set" is also in "dataset").
    await user.type(within(dialog).getByRole("combobox"), "set");
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole("option")
          .slice(0, 2)
          .map((option) => option.textContent),
      ).toEqual(["Set-ups", "Settings"]),
    );
    await user.type(within(dialog).getByRole("combobox"), "t");
    await waitFor(() =>
      expect(within(dialog).getAllByRole("option")[0]).toHaveTextContent("Settings"),
    );
    await user.keyboard("{Enter}");

    expect(router.push).toHaveBeenCalledWith("/app/settings");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists recent analyses and datasets once opened", async () => {
    const user = userEvent.setup();
    const api = mockLists();
    renderWithClient(<CommandMenu />);

    // Nothing is fetched until the palette is opened.
    expect(api.calls).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Search and commands" }));

    const analysis = await screen.findByRole("option", { name: /Revenue growth by region/ });
    expect(await screen.findByRole("option", { name: /sample_sales/ })).toBeInTheDocument();

    await user.click(analysis);
    expect(router.push).toHaveBeenCalledWith("/app/analyses/a-1");
  });

  it("jumps to the pages of workflows only where there are any", async () => {
    const user = userEvent.setup();
    mockLists();
    const { unmount } = renderWithClient(<CommandMenu />);
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: "Approvals" }));
    expect(router.push).toHaveBeenCalledWith("/app/approvals");
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: "Connections" }));
    expect(router.push).toHaveBeenCalledWith("/app/connections");
    unmount();

    mockLists(false);
    renderWithClient(<CommandMenu />);
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("option", { name: /Revenue growth by region/ });
    expect(screen.getByRole("option", { name: "Datasets" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Workflows" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Approvals" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Connections" })).not.toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    const user = userEvent.setup();
    mockLists();
    renderWithClient(<CommandMenu />);

    await user.keyboard("{Meta>}k{/Meta}");
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("combobox"), "zzzz-no-match");

    expect(await within(dialog).findByText("No results.")).toBeInTheDocument();
  });
});
