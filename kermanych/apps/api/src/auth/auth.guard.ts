import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService } from "./auth.service";
import { fromPreviewPage, isPreviewApi, previewRefusal } from "./preview-origin";
import { IS_PUBLIC_KEY } from "./public.decorator";

type GuardedRequest = {
  headers: Record<string, string | string[] | undefined>;
  user?: { id: string };
};

// Who a preview api's requests come from (see canActivate).
export const PREVIEW_USER = "preview";

// The token of an `Authorization: Bearer <token>` header, if any. Shared with
// POST and DELETE /api/auth/session, where the current bearer proves the caller is the ui.
export function bearerToken(headers: Record<string, string | string[] | undefined>): string | undefined {
  const raw = headers.authorization ?? headers.Authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : undefined;
}

@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  constructor(
    private auth: AuthService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<GuardedRequest>();

    // A PREVIEW api — the throwaway second api a session's live preview starts (the Kermanych
    // repository's .kermanych/preview.json sets KERMANYCH_PREVIEW) — has no sign-in: it is bound
    // to no cloud project, and no OAuth round trip can reach its random port. It admits what
    // the preview's own page sends, as a demo user, and refuses every other request: the
    // process runs as the operator, terminal and files included (preview-origin.ts).
    // `AuthService.current()` stays undefined, so every cloud path in that process keeps
    // refusing with "not signed in". The real api — standalone or hosted in Electron — never
    // sets the variable. The ui half of the switch is apps/ui/src/lib/preview.ts.
    if (isPreviewApi()) {
      if (!fromPreviewPage(req.headers)) throw new UnauthorizedException(previewRefusal());
      req.user = { id: PREVIEW_USER };
      return true;
    }

    const token = bearerToken(req.headers);
    if (!token) throw new UnauthorizedException("missing bearer token");

    // ONLY the cached token — or the same user's token it just replaced, while the ui's
    // handoff of the new one is in flight — is accepted, expiry included
    // (AuthService.userForToken). The machine's owner is unambiguous, and refusing local
    // session control because a JWT aged out (or because Supabase is unreachable) would
    // break Requirement 7. Cloud freshness only gates cloud pushes, which queue in the
    // outbox instead.
    //
    // An unknown bearer is refused even when the cloud would happily verify it:
    // adopting it here silently undid DELETE /api/auth/session, because the same
    // still-valid token re-created the session the user had just ended.
    // POST /api/auth/session is the sole way to establish a local session.
    const userId = this.auth.userForToken(token);
    if (userId) {
      req.user = { id: userId };
      return true;
    }

    throw new UnauthorizedException("invalid access token");
  }
}
