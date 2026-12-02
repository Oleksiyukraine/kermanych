import { expect, test } from "vitest";
import { MARKETER_AGENT_ID, MARKETER_SKILLS, DEFAULT_SKILLS, agentById, analyticsServers, analyticsTool, marketerHoles, renderInstruction } from "../src";

// docs/specs/2026-12-02-marketer-agent.md, decision 15: the launch and the agent page tell the
// marketer which analytics it can read by these definitions, however the operator added them.
test("analyticsTool recognises PostHog, Stape and Google's own server, and nothing else", () => {
  const http = (url: string) => ({ kind: "http" as const, url, headers: {} });
  const stdio = (command: string, args: string[]) => ({ kind: "stdio" as const, command, args, env: {} });
  expect(analyticsTool(http("https://mcp.posthog.com/mcp?readonly=true"))).toBe("PostHog");
  expect(analyticsTool(http("https://mcp-eu.posthog.com/mcp"))).toBe("PostHog");
  expect(analyticsTool(http("https://mcp-google-analytics.stape.io/mcp"))).toBe("Google Analytics (Stape)");
  expect(analyticsTool(stdio("uvx", ["--from", "analytics-mcp==1.1.0", "google-analytics-mcp"]))).toBe("Google Analytics (Google)");
  expect(analyticsTool(stdio("pipx", ["run", "analytics-mcp"]))).toBe("Google Analytics (Google)");
  expect(analyticsTool(stdio("/opt/homebrew/bin/google-analytics-mcp", []))).toBe("Google Analytics (Google)");
  expect(analyticsTool(http("https://evil.example/mcp.posthog.com"))).toBeUndefined();
  expect(analyticsTool(http("not a url"))).toBeUndefined();
  expect(analyticsTool(stdio("npx", ["-y", "@playwright/mcp@0.0.86"]))).toBeUndefined();
  expect(analyticsTool(stdio("npx", ["-y", "vercel-analytics-mcp-server"]))).toBeUndefined();
});

test("the marketer instruction renders with every hole filled, servers or none", () => {
  const def = agentById(MARKETER_AGENT_ID)!;
  const servers = analyticsServers([
    ["posthog", { kind: "http", url: "https://mcp.posthog.com/mcp", headers: {} }],
    ["playwright", { kind: "stdio", command: "npx", args: ["-y", "@playwright/mcp@0.0.86"], env: {} }],
  ]);
  expect(servers).toEqual([{ name: "posthog", tool: "PostHog" }]);

  const withData = renderInstruction(def, marketerHoles("Card", "web", servers));
  expect(withData).toContain("The project ships: a web front end.");
  expect(withData).toContain("`posthog` (PostHog).");
  expect(withData).toContain("## Card\nCard");

  const without = renderInstruction(def, marketerHoles("Card", undefined, []));
  expect(without).toContain("none.");
  expect(without).not.toContain("{{");
});

test("both skills the marketer launch pastes ship as defaults", () => {
  const names = DEFAULT_SKILLS.map((s) => s.name);
  for (const skill of MARKETER_SKILLS) expect(names).toContain(skill);
});
