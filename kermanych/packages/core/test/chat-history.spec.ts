import { expect, test } from "vitest";
import { chatHistory } from "../src/chat-history";

test("a turn at the limit is whole, one past it is cut to the limit", () => {
  expect(chatHistory([{ role: "user", text: "a".repeat(2000) }])[0]?.text).toBe("a".repeat(2000));
  expect(chatHistory([{ role: "user", text: "a".repeat(2001) }])[0]?.text).toBe(`${"a".repeat(1999)}…`);
});

test("the cut never leaves half of a surrogate pair", () => {
  // The pair sits across character 1999, where the cut falls.
  const [turn] = chatHistory([{ role: "assistant", text: `${"a".repeat(1998)}😀${"b".repeat(50)}` }]);
  expect(turn?.text).toBe(`${"a".repeat(1998)}…`);
});

test("lines that are no turns do not use up the eight", () => {
  const turns = Array.from({ length: 9 }, (_, i) => [
    { role: "user", text: `q${i}` },
    { role: "result", text: "Ризик R-004 занесено" },
    { role: "card", text: undefined },
  ]).flat();
  expect(chatHistory(turns).map((t) => t.text)).toEqual(["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8"]);
});
