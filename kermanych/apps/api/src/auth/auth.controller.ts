import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Headers, Post, ServiceUnavailableException } from "@nestjs/common";
import { AuthService, verificationUnavailable } from "./auth.service";
import { bearerToken } from "./auth.guard";
import { Public } from "./public.decorator";
import { provesAppUi } from "./ui-proof";

type RequestHeaders = Record<string, string | string[] | undefined>;

@Controller("auth")
export class AuthController {
  constructor(private auth: AuthService) {}

  // The two session writes are the only public routes: the ui has to reach them with a bearer the
  // api does not know — none before the first sign-in, a forgotten one after a handoff a sleep
  // broke. So each must come from the app's own ui (ui-proof.ts): the current bearer, the
  // desktop app's per-launch key, or a trusted dev-ui Origin. A valid Supabase JWT alone
  // is not enough: any page in the operator's browser could otherwise push its own
  // account's token and take over the api. 403, not 401: a 401 makes the ui hand its
  // session over, which is this very request.
  private requireUi(headers: RequestHeaders): void {
    if (!this.auth.userForToken(bearerToken(headers)) && !provesAppUi(headers)) {
      throw new ForbiddenException("the session handoff must come from the Kermanych ui");
    }
  }

  // 400 refuses the token, and the ui signs out on it; 503 says the cloud could not be asked.
  @Public()
  @Post("session")
  async setSession(@Body() body: { accessToken: string }, @Headers() headers: RequestHeaders) {
    this.requireUi(headers);
    try {
      if (!body?.accessToken) throw new Error("accessToken is required");
      return await this.auth.setToken(body.accessToken);
    } catch (err) {
      const message = (err as Error).message;
      throw verificationUnavailable(err) ? new ServiceUnavailableException(message) : new BadRequestException(message);
    }
  }

  // Sign-out. A bearer the api no longer knows is accepted with the ui's proof: refusing it left
  // the api signed in with a token nobody refreshes. A stray request still cannot log the
  // machine out.
  @Public()
  @Delete("session")
  clearSession(@Headers() headers: RequestHeaders) {
    this.requireUi(headers);
    this.auth.clear();
    return { ok: true };
  }

  // Guarded like every other route: reaching this handler means the guard already
  // matched the bearer against the cached session, so `current()` is defined.
  @Get("session")
  getSession() {
    const cur = this.auth.current()!;
    return {
      signedIn: true,
      userId: cur.userId,
      githubUsername: cur.githubUsername,
      expiresAt: cur.expiresAt,
    };
  }
}
