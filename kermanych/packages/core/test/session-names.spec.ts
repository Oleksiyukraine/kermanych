import { describe, expect, it } from "vitest";
import {
  explorationTaskName,
  isDefaultResearchName,
  prefixedSessionName,
  researchSessionName,
  scheduleRunTitle,
  synergySessionName,
} from "../src/session-names";

describe("session names", () => {
  it("words a generated name in the locale active at creation", () => {
    expect(researchSessionName("uk", 2)).toBe("дослідження 2");
    expect(researchSessionName("en", 2)).toBe("research 2");
    expect(prefixedSessionName("uk", "fork", "Login")).toBe("гілка: Login");
    expect(prefixedSessionName("en", "fork", "Login")).toBe("branch: Login");
    expect(prefixedSessionName("en", "review", "Login")).toBe("review: Login");
    expect(prefixedSessionName("en", "tester", "Login")).toBe("testing: Login");
    expect(prefixedSessionName("en", "scenario", "Cart")).toBe("test: Cart");
    expect(prefixedSessionName("uk", "exploration", "main")).toBe("дослідження: main");
    expect(prefixedSessionName("en", "exploration", "main")).toBe("exploration: main");
    expect(explorationTaskName("en")).toBe("Exploratory testing");
    expect(synergySessionName("uk", { page: "/users" })).toBe("Синергія: /users");
    expect(synergySessionName("en", { day: "17.12 14:05" })).toBe("Synergy 17.12 14:05");
    expect(scheduleRunTitle("en", "Report", "2026-11-06 19:00")).toBe("Schedule · Report · 2026-11-06 19:00");
  });

  it("recognises a generated research name in either language, and a legacy one", () => {
    expect(isDefaultResearchName("дослідження 3")).toBe(true);
    expect(isDefaultResearchName("research 3")).toBe(true);
    expect(isDefaultResearchName("чат 1")).toBe(true);
    expect(isDefaultResearchName("research billing")).toBe(false);
    expect(isDefaultResearchName("my research 3")).toBe(false);
  });
});
