// «Маркетолог» (docs/specs/2026-12-02-marketer-agent.md): the card mode that analyses how people
// use a product or sets its tracking up. Kermanych collects nothing itself (decision 1): the
// project's own PostHog / GA4 reach the agent through the MCP servers in its repository
// (decision 3). This module owns what the launch tells the agent about them. Pure: no fs.

import type { McpServerDef } from "./mcp";
import type { Platform } from "./platform";

// The two default skills that carry the method (decision 12), resolved by name like
// `deep-analysis`, so a project, workspace or repository skill of the same name wins. Every
// marketer launch pastes both after the instruction.
export const PRODUCT_ANALYTICS_SKILL = "product-analytics";
export const ANALYTICS_SETUP_SKILL = "analytics-setup";
export const MARKETER_SKILLS: readonly string[] = [PRODUCT_ANALYTICS_SKILL, ANALYTICS_SETUP_SKILL];

// The hosted analytics MCP servers the «Аналітика» catalog group offers (decision 15), by host.
const ANALYTICS_HOSTS: Readonly<Record<string, string>> = {
  "mcp.posthog.com": "PostHog",
  "mcp-eu.posthog.com": "PostHog",
  "mcp-google-analytics.stape.io": "Google Analytics (Stape)",
};

// Google's own GA4 server is a PyPI package started by uvx / pipx; any argument naming it counts.
const GA_PACKAGE_RE = /(^|[^a-z-])(google-)?analytics-mcp\b/;

/** Which analytics tool a server definition reaches, or undefined when it is not one (decision 15). */
export function analyticsTool(def: McpServerDef): string | undefined {
  if (def.kind === "http") {
    let host: string;
    try {
      host = new URL(def.url).hostname;
    } catch {
      return undefined;
    }
    return ANALYTICS_HOSTS[host];
  }
  return [def.command, ...def.args].some((a) => GA_PACKAGE_RE.test(a)) ? "Google Analytics (Google)" : undefined;
}

/** One analytics server of a project: its name in the MCP files and the tool it reaches. */
export type AnalyticsServer = { name: string; tool: string };

/** The analytics servers among a project's MCP servers, in their order. */
export function analyticsServers(servers: Iterable<readonly [string, McpServerDef]>): AnalyticsServer[] {
  const out: AnalyticsServer[] = [];
  for (const [name, def] of servers) {
    const tool = analyticsTool(def);
    if (tool) out.push({ name, tool });
  }
  return out;
}

const PLATFORM_WORDS: Record<Platform, string> = {
  web: "a web front end",
  backend: "a back end",
  mobile: "a mobile app",
};

/**
 * The marketer instruction's holes (decision 12): the card, what the project ships, and the
 * analytics servers its root MCP files define — or why there are none, so the agent knows at once
 * whether it can read data or must start with setup.
 */
export function marketerHoles(task: string, platform: Platform | undefined, servers: readonly AnalyticsServer[]): Record<string, string> {
  const analytics = servers.length
    ? servers.map((s) => `\`${s.name}\` (${s.tool})`).join(", ") + "."
    : "none. The repository's MCP files define no PostHog or Google Analytics server; the operator connects one in «ШІ-команда → MCP-сервери» (group «Аналітика»), or the setup adds it to `.mcp.json`.";
  return {
    task,
    platform: platform ? PLATFORM_WORDS[platform] : "not set in Kermanych — infer it from the repository",
    analytics,
  };
}
