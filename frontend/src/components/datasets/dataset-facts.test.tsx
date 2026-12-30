import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { dataset } from "@/test/fixtures";
import { DatasetFacts } from "./dataset-facts";

const labels = () => screen.getAllByRole("term").map((term) => term.textContent);

describe("DatasetFacts", () => {
  it("shows the format of an uploaded file and when it was uploaded", () => {
    render(<DatasetFacts dataset={dataset} />);
    expect(screen.getByText("CSV")).toBeInTheDocument();
    expect(labels()).toContain("Uploaded");
  });

  it("does not call the table of a run a file that was uploaded", () => {
    render(<DatasetFacts dataset={{ ...dataset, file_format: "run" }} />);
    expect(screen.getByText("Table of a run")).toBeInTheDocument();
    expect(labels()).toContain("Created");
    expect(labels()).not.toContain("Uploaded");
  });
});
