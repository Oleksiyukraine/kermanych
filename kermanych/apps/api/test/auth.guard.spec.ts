import "reflect-metadata";
import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { afterEach, expect, test, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RegistryService } from "../src/registry/registry.service";
import { AuthService, type CloudClientFactory } from "../src/auth/auth.service";
import { SupabaseAuthGuard } from "../src/auth/auth.guard";
import { Public } from "../src/auth/public.decorator";

// A full override pair, so cloudEnv("api") resolves to this fixture instead of
// the built-in team project. The stub factory never dials out either way, but a
// test must not carry the team's URL in it by accident.
process.env.SUPABASE_URL = "http://127.0.0.1:54421";
process.env.SUPABASE_ANON_KEY = "test-anon-key";

// A JWT-shaped string. `getClaims` normally verifies the signature against the
// project's JWKS; the stub below stands in for that, and `jwtExpiry` only ever
// reads the `exp` claim. Deliberately no jose/JWKS dependency (spec D4).
function jwt(payload: Record<string, unknown>): string {
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${seg({ alg: "ES256", typ: "JWT" })}.${seg(payload)}.sig`;
}

const FRESH = jwt({ sub: "u-1", exp: Math.floor(Date.now() / 1000) + 3600 });
const EXPIRED = jwt({ sub: "u-1", exp: 1_000 });

// getClaims succeeds only for the tokens in `accept`; everything else looks like
// an invalid token, and `offline` makes every call look like a dead network.
// getUser is stubbed too, because AuthService falls back to it when getClaims
// returns `{ data: null, error: null }` (symmetric-secret projects).
function factory(accept: Record<string, string>, offline = false): CloudClientFactory {
  return () =>
    ({
      auth: {
        getClaims: async (token?: string) => {
          if (offline) throw new Error("fetch failed");
          const userId = token ? accept[token] : undefined;
          if (!userId) return { data: null, error: { message: "invalid JWT" } };
          const exp = JSON.parse(
            Buffer.from(token!.split(".")[1]!, "base64url").toString("utf8"),
          ) as { exp?: number };
          return {
            data: {
              claims: { sub: userId, exp: exp.exp, user_metadata: { user_name: "octocat" } },
              header: { alg: "ES256" },
              signature: new Uint8Array(),
            },
            error: null,
          };
        },
        getUser: async (token?: string) => {
          if (offline) throw new Error("fetch failed");
          const userId = token ? accept[token] : undefined;
          if (!userId) return { data: { user: null }, error: { message: "invalid JWT" } };
          return { data: { user: { id: userId, user_metadata: { user_name: "octocat" } } }, error: null };
        },
      },
    }) as unknown as SupabaseClient;
}

function ctx(
  headers: Record<string, string | undefined>,
  handler: object = () => undefined,
): { context: ExecutionContext; req: { headers: typeof headers; user?: { id: string } } } {
  const req: { headers: typeof headers; user?: { id: string } } = { headers };
  const context = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
  return { context, req };
}

class ProbeController {
  @Public()
  open() {
    return "ok";
  }

  guarded() {
    return "ok";
  }
}

test("a request with no Authorization header is rejected", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({}));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const { context } = ctx({});
  await expect(guard.canActivate(context)).rejects.toThrow("missing bearer token");
});

// A preview api (the repository's .kermanych/preview.json sets KERMANYCH_PREVIEW) has no session
// to present, so the guard lets the previewed ui in with no Authorization header — that is what
// replaces its login screen — and tells it from any other page by its Origin.
afterEach(() => vi.unstubAllEnvs());

test.each(["http://localhost:5999", "http://127.0.0.1:5999"])("a preview api admits its own page (%s) as the demo user", async (origin) => {
  vi.stubEnv("KERMANYCH_PREVIEW", "1");
  vi.stubEnv("KERMANYCH_PREVIEW_WEB_PORT", "5999");
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({}));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const { context, req } = ctx({ origin });
  await expect(guard.canActivate(context)).resolves.toBe(true);
  expect(req.user).toEqual({ id: "preview" });
  // No session was invented on the way in: cloud paths in a preview must keep refusing.
  expect(auth.current()).toBeUndefined();
  expect(reg.getAuthSession()).toBeUndefined();
});

test.each([undefined, "null", "http://evil.example", "http://localhost:5998", "https://localhost:5999", "http://localhost:5999.evil.example"])(
  "a preview api refuses a request with Origin %s and names the one it accepts",
  async (origin) => {
    vi.stubEnv("KERMANYCH_PREVIEW", "1");
    vi.stubEnv("KERMANYCH_PREVIEW_WEB_PORT", "5999");
    const reg = new RegistryService(":memory:");
    const auth = new AuthService(reg, factory({ [FRESH]: "u-1" }));
    await auth.setToken(FRESH);
    const guard = new SupabaseAuthGuard(auth, new Reflector());
    // Not even with a bearer the real api would take.
    const { context, req } = ctx({ origin, authorization: `Bearer ${FRESH}` });
    const refusal = guard.canActivate(context);
    await expect(refusal).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(refusal).rejects.toThrow('"Origin: http://localhost:5999"');
    expect(req.user).toBeUndefined();
  },
);

test.each([undefined, "", "web"])("a preview api with the web port %j refuses every request", async (port) => {
  vi.stubEnv("KERMANYCH_PREVIEW", "1");
  vi.stubEnv("KERMANYCH_PREVIEW_WEB_PORT", port);
  const guard = new SupabaseAuthGuard(new AuthService(new RegistryService(":memory:"), factory({})), new Reflector());
  for (const origin of [undefined, "http://localhost", "http://localhost:", `http://localhost:${port}`]) {
    const refusal = guard.canActivate(ctx({ origin }).context);
    await expect(refusal).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(refusal).rejects.toThrow("KERMANYCH_PREVIEW_WEB_PORT");
  }
});

test("an unknown token with no reachable cloud is rejected", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1" }, true));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const { context } = ctx({ authorization: `Bearer ${FRESH}` });
  await expect(guard.canActivate(context)).rejects.toThrow("invalid access token");
});

test("the cached token passes and exposes the user id on the request", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1" }));
  await auth.setToken(FRESH);
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const { context, req } = ctx({ authorization: `Bearer ${FRESH}` });
  await expect(guard.canActivate(context)).resolves.toBe(true);
  expect(req.user).toEqual({ id: "u-1" });
});

test("an EXPIRED cached token still controls the local machine (offline rule)", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [EXPIRED]: "u-1" }));
  await auth.setToken(EXPIRED);
  expect(auth.current()?.expiresAt).toBe(new Date(1_000_000).toISOString());

  // Cloud is gone now, and the token is long expired — local control must survive.
  const offline = new AuthService(reg, factory({}, true));
  const guard = new SupabaseAuthGuard(offline, new Reflector());
  const { context, req } = ctx({ authorization: `Bearer ${EXPIRED}` });
  await expect(guard.canActivate(context)).resolves.toBe(true);
  expect(req.user).toEqual({ id: "u-1" });
});

test("an unknown token is refused even when the cloud would verify it", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-9" }));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const { context, req } = ctx({ authorization: `Bearer ${FRESH}` });
  await expect(guard.canActivate(context)).rejects.toThrow("invalid access token");
  expect(req.user).toBeUndefined();
  // Adopting it would have written a session nobody asked for. POST
  // /api/auth/session is the only way in.
  expect(reg.getAuthSession()).toBeUndefined();
});

test("after DELETE /api/auth/session the same bearer is refused", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1" }));
  await auth.setToken(FRESH);
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  await expect(guard.canActivate(ctx({ authorization: `Bearer ${FRESH}` }).context)).resolves.toBe(
    true,
  );

  // What DELETE /api/auth/session does. The token itself is still perfectly
  // valid upstream, so an adopting guard would have resurrected the session.
  auth.clear();
  const after = ctx({ authorization: `Bearer ${FRESH}` });
  await expect(guard.canActivate(after.context)).rejects.toThrow("invalid access token");
  expect(after.req.user).toBeUndefined();
});

// A refresh hands the ui a new token while its earlier requests are still in flight with the
// old one, and setToken switches the cache before it answers. Refusing the old token there
// 401'd the ui's own requests and signed the operator out on every refresh.
test("a token refresh keeps the replaced token of the same user valid until sign-out", async () => {
  const ROTATED = jwt({ sub: "u-1", exp: Math.floor(Date.now() / 1000) + 7200 });
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1", [ROTATED]: "u-1" }));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  await auth.setToken(FRESH);
  await auth.setToken(ROTATED);

  const old = ctx({ authorization: `Bearer ${FRESH}` });
  await expect(guard.canActivate(old.context)).resolves.toBe(true);
  expect(old.req.user).toEqual({ id: "u-1" });
  // A retried handoff of the current token is no rotation: the replaced one stays honoured.
  await auth.setToken(ROTATED);
  await expect(guard.canActivate(ctx({ authorization: `Bearer ${FRESH}` }).context)).resolves.toBe(true);

  // DELETE /api/auth/session still ends BOTH.
  auth.clear();
  await expect(guard.canActivate(ctx({ authorization: `Bearer ${FRESH}` }).context)).rejects.toThrow("invalid access token");
  await expect(guard.canActivate(ctx({ authorization: `Bearer ${ROTATED}` }).context)).rejects.toThrow(
    "invalid access token",
  );
});

test("a different user signing in does not inherit the previous user's token", async () => {
  const OTHER = jwt({ sub: "u-2", exp: Math.floor(Date.now() / 1000) + 3600 });
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1", [OTHER]: "u-2" }));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  await auth.setToken(FRESH);
  await auth.setToken(OTHER);
  await expect(guard.canActivate(ctx({ authorization: `Bearer ${FRESH}` }).context)).rejects.toThrow("invalid access token");
});

test("a @Public() handler bypasses the guard entirely", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({}));
  const guard = new SupabaseAuthGuard(auth, new Reflector());
  const open = ctx({}, ProbeController.prototype.open);
  await expect(guard.canActivate(open.context)).resolves.toBe(true);

  const guarded = ctx({}, ProbeController.prototype.guarded);
  await expect(guard.canActivate(guarded.context)).rejects.toThrow("missing bearer token");
});

test("onToken listeners fire after the row is written, and clear() fires nothing", async () => {
  const reg = new RegistryService(":memory:");
  const auth = new AuthService(reg, factory({ [FRESH]: "u-1" }));
  const seen: { userId: string; accessToken: string; persisted?: string }[] = [];
  auth.onToken((a) => seen.push({ ...a, persisted: reg.getAuthSession()?.accessToken }));

  await auth.setToken(FRESH);
  expect(seen).toEqual([{ userId: "u-1", accessToken: FRESH, persisted: FRESH }]);

  auth.clear();
  expect(seen).toHaveLength(1);
  expect(reg.getAuthSession()).toBeUndefined();
  expect(() => auth.cloudClient()).toThrow("not signed in");
});
