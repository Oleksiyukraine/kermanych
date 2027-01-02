import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "kermanych:isPublic";

// SupabaseAuthGuard is registered as APP_GUARD, so it covers every route in the
// app. @Public() is the only escape hatch: it marks the handful of endpoints that
// must work without a bearer the api knows — today POST and DELETE /api/auth/session, which
// check the ui's proof themselves (auth.controller.ts).
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
