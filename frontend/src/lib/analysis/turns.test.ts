import { describe, expect, it } from "vitest";
import { analysis } from "@/test/fixtures";
import { groupTurns } from "./turns";

describe("groupTurns", () => {
  it("pairs each question with its answer and keeps unanswered turns", () => {
    const base = analysis();
    const followUp = { ...base.messages[0]!, id: "m3", turn: 2, content: "And by channel?" };
    const turns = groupTurns([...base.messages, followUp]);

    expect(turns.map((turn) => [turn.turn, turn.question?.content, Boolean(turn.answer)])).toEqual([
      [1, "Which regions are underperforming?", true],
      [2, "And by channel?", false],
    ]);
  });
});
