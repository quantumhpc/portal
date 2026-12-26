/**
 * What an API token may do. No Node imports: middleware.ts and the browser
 * load this file too.
 *
 * Several routes change jobs over GET, so the HTTP method says nothing about
 * the scope needed. Every action a token may take is listed here by name.
 * Anything not listed refuses tokens.
 */

export const TOKEN_SCOPES = {
  "jobs:read": "See jobs, queues and job output",
  "jobs:submit": "Submit jobs",
  "jobs:manage": "Cancel, hold and release jobs",
} as const;

export type TokenScope = keyof typeof TOKEN_SCOPES;

export const isTokenScope = (v: unknown): v is TokenScope =>
  typeof v === "string" && Object.hasOwn(TOKEN_SCOPES, v);

export const TOKEN_PREFIX = "qhpc_";
export const MAX_EXPIRY_DAYS = 365;

interface TokenRoute {
  method: string;
  path: RegExp;
  /** Scope by `?action=`, or one scope for a route without actions. */
  scope: TokenScope | Map<string, TokenScope>;
}

const ROUTES: TokenRoute[] = [
  {
    method: "GET",
    path: /^\/api\/manager\/jobs$/,
    scope: new Map<string, TokenScope>([
      ["list", "jobs:read"],
      ["info", "jobs:read"],
      ["full", "jobs:read"],
      ["files", "jobs:read"],
      ["cancel", "jobs:manage"],
      ["hold", "jobs:manage"],
      ["release", "jobs:manage"],
    ]),
  },
  {
    method: "GET",
    path: /^\/api\/jobs$/,
    scope: new Map<string, TokenScope>([
      ["list", "jobs:read"],
      ["info", "jobs:read"],
      ["residuals", "jobs:read"],
    ]),
  },
  { method: "GET", path: /^\/api\/jobs\/[^/]+\/output\/stream$/, scope: "jobs:read" },
  { method: "GET", path: /^\/api\/manager\/queues$/, scope: "jobs:read" },
  { method: "POST", path: /^\/api\/manager\/submit$/, scope: "jobs:submit" },
];

/** True when some action on this path accepts a token. The route still checks the token and its scope. */
export function acceptsTokens(pathname: string): boolean {
  return ROUTES.some((r) => r.path.test(pathname));
}

/** Scope a token needs for this request, or null when tokens are refused. */
export function requiredScope(method: string, pathname: string, action: string | null): TokenScope | null {
  const route = ROUTES.find((r) => r.method === method && r.path.test(pathname));
  if (!route) return null;
  return typeof route.scope === "string" ? route.scope : route.scope.get(action ?? "") ?? null;
}

/**
 * The portal token in an Authorization header, or null.
 * Bearer values without our prefix are ignored: some single sign-on proxies
 * add their own to every request.
 */
export function bearerToken(header: string | null): string | null {
  const m = header?.match(/^Bearer +(\S+)$/i);
  return m && m[1].startsWith(TOKEN_PREFIX) ? m[1] : null;
}
