import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderWithClient } from "@/test/utils";
import { DeleteAccount } from "./delete-account";

describe("DeleteAccount", () => {
  it("forgets the password when it is cancelled", async () => {
    const user = userEvent.setup();
    renderWithClient(<DeleteAccount />);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.type(screen.getByLabelText("Confirm with your password"), "my-password-1");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByLabelText("Confirm with your password")).toHaveValue("");
  });
});
