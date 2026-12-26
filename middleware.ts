import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { withAuth, type NextRequestWithAuth } from "next-auth/middleware";
import { acceptsTokens, bearerToken } from "@/lib/auth/token-scopes";

const sessionAuth = withAuth({});

// Next 16 requires the middleware function to be statically visible in this
// module — a bare re-export from next-auth is not recognized at build time.
export default function middleware(req: NextRequest, event: NextFetchEvent) {
  const { pathname } = req.nextUrl;
  // Token clients need a status code, not a redirect to sign-in.
  if (pathname.startsWith("/api/") && bearerToken(req.headers.get("authorization"))) {
    // The route itself checks the token and its scope (getApiUser).
    if (acceptsTokens(pathname)) return NextResponse.next();
    return NextResponse.json({ error: "API tokens can't be used for this action" }, { status: 403 });
  }
  return sessionAuth(req as NextRequestWithAuth, event);
}

// Excluded routes check the session themselves:
// - api/data/tus: middleware buffers request bodies (10 MB cap), breaking upload chunks.
// - api/vnc/authorize: nginx auth_request needs 401/403, not a redirect to sign-in.
export const config = {
  matcher: [
    "/((?!login|api/auth|api/data/tus|api/vnc/authorize|_next/static|_next/image|favicon.ico|icon.svg|logos|img|apps).*)",
  ],
};
