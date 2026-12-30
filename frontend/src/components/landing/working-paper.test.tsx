import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkingPaper } from "./working-paper";

it("says how many figures of the example agree and how many were left open", () => {
  render(<WorkingPaper />);
  expect(
    screen.getByText("35 figures agree with the computed results, 2 not checked"),
  ).toBeInTheDocument();
});
