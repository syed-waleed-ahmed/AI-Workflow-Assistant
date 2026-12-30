import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

function Page({ onClose }: { onClose?: (event: Event) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Delete</button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete this?"
        description="It will be gone."
        confirmLabel="Yes, delete"
        onConfirm={() => setOpen(false)}
        onCloseAutoFocus={onClose}
      />
    </>
  );
}

describe("ConfirmDialog", () => {
  it("starts at the harmless button and gives the focus back to what opened it", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Delete" });
    await user.click(opener);
    expect(await screen.findByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(opener).toHaveFocus());
  });

  it("lets the page choose another place for the focus", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn((event: Event) => event.preventDefault());
    render(<Page onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(await screen.findByRole("button", { name: "Yes, delete" }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Delete" })).not.toHaveFocus();
  });
});
