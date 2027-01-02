// The session handoff around a sleep (docs/specs/2027-01-02-signout-after-sleep.md): the answer does
// not wait for the profile, and an answer of the cloud that comes late changes nothing.
import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const reads = vi.hoisted(() => ({
  language: vi.fn(async (): Promise<string | null> => null),
  level: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock("@kermanych/cloud", () => ({
  cloudEnv: () => ({ url: "https://cloud.test", apiKey: "key" }),
  createCloudClient: () => {
    throw new Error("the tests pass their own factory");
  },
  getMyAgentLanguage: reads.language,
  getMySkillImprovementLevel: reads.level,
}));

import { RegistryService } from "../src/registry/registry.service";
import { AuthService, type CloudClientFactory } from "../src/auth/auth.service";

// What a verification waits for, by token; everything else verifies at once.
const held = new Map<string, Promise<void>>();
// Tokens read `<user>.<n>`.
const factory: CloudClientFactory = () =>
  ({
    auth: {
      getClaims: async (token: string) => {
        await held.get(token);
        return { data: { claims: { sub: token.split(".")[0], exp: 4_000_000_000 } }, error: null };
      },
    },
  }) as unknown as SupabaseClient;

const never = Promise.withResolvers<never>().promise;
const A = "u1.a";
const B = "u1.b";
const C = "u1.c";

let registry: RegistryService;
let auth: AuthService;

beforeEach(() => {
  held.clear();
  reads.language.mockReset().mockResolvedValue(null);
  reads.level.mockReset().mockResolvedValue(null);
  registry = new RegistryService(":memory:");
  auth = new AuthService(registry, factory);
});

describe("setToken", () => {
  it("answers while the profile reads hang, so the ui moves on before the next token", async () => {
    await auth.setToken(A);
    reads.language.mockReturnValueOnce(never);
    reads.level.mockReturnValueOnce(never);

    await expect(auth.setToken(B)).resolves.toEqual({ userId: "u1", githubUsername: undefined });
    // The ui took B on that answer; the next refresh replaces it and B stays good meanwhile.
    await auth.setToken(C);
    expect(auth.userForToken(B)).toBe("u1");
    expect(auth.userForToken(C)).toBe("u1");
    // Still one replaced token, not a list.
    expect(auth.userForToken(A)).toBeUndefined();
  });

  it("caches the language and the level once their reads land", async () => {
    reads.language.mockResolvedValueOnce("uk");
    reads.level.mockResolvedValueOnce("off");
    await auth.setToken(A);
    await vi.waitFor(() => expect(registry.getAuthSession()).toMatchObject({ accessToken: A, agentLanguage: "uk", skillImprovementLevel: "off" }));

    // A refresh whose own reads hang keeps both.
    reads.language.mockReturnValueOnce(never);
    reads.level.mockReturnValueOnce(never);
    await auth.setToken(B);
    expect(registry.getAuthSession()).toMatchObject({ accessToken: B, agentLanguage: "uk", skillImprovementLevel: "off" });

    // Another account starts from its own.
    await auth.setToken("u2.a");
    expect(registry.getAuthSession()).toMatchObject({ userId: "u2", agentLanguage: undefined });
    expect(registry.getAuthSession()?.skillImprovementLevel).toBeUndefined();
  });

  const late: [string, () => unknown, object | undefined][] = [
    ["a newer token", () => auth.setToken(B), { accessToken: B, agentLanguage: undefined }],
    ["another account", () => auth.setToken("u2.a"), { userId: "u2", agentLanguage: undefined }],
    ["a sign-out", () => auth.clear(), undefined],
    ["the operator's own choice", () => registry.setAuthSession({ ...registry.getAuthSession()!, agentLanguage: "en" }), { accessToken: A, agentLanguage: "en" }],
  ];
  it.each(late)("a read that lands after %s writes nothing", async (_what, meanwhile, expected) => {
    const read = Promise.withResolvers<string | null>();
    reads.language.mockReturnValueOnce(read.promise);
    await auth.setToken(A);
    await meanwhile();
    read.resolve("uk");
    // Past the write the read would make.
    await sleep(0);
    if (expected) expect(registry.getAuthSession()).toMatchObject(expected);
    else expect(registry.getAuthSession()).toBeUndefined();
  });

  it("a verification that ends late neither replaces a newer token nor undoes a sign-out", async () => {
    await auth.setToken(A);
    const slow = Promise.withResolvers<void>();
    held.set(B, slow.promise);
    const first = auth.setToken(B);
    await auth.setToken(C);
    slow.resolve();
    await expect(first).resolves.toMatchObject({ userId: "u1" });
    expect(auth.current()?.accessToken).toBe(C);
    expect(registry.getAuthSession()?.accessToken).toBe(C);

    const slower = Promise.withResolvers<void>();
    held.set(B, slower.promise);
    const second = auth.setToken(B);
    auth.clear();
    slower.resolve();
    await second;
    expect(auth.current()).toBeUndefined();
    expect(registry.getAuthSession()).toBeUndefined();
  });
});
