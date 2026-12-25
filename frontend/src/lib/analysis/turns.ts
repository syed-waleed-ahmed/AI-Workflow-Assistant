import type { AnalysisMessage } from "@/lib/api/types";

export interface Turn {
  turn: number;
  question?: AnalysisMessage;
  answer?: AnalysisMessage;
}

/** Groups the flat message list into question/answer pairs, one per turn. */
export function groupTurns(messages: readonly AnalysisMessage[]): Turn[] {
  const turns = new Map<number, Turn>();
  for (const message of messages) {
    const entry = turns.get(message.turn) ?? { turn: message.turn };
    if (message.role === "user") entry.question = message;
    else entry.answer = message;
    turns.set(message.turn, entry);
  }
  return [...turns.values()].sort((a, b) => a.turn - b.turn);
}
