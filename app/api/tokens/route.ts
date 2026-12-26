/**
 * API tokens of the logged-in user. Session only: a token can't manage tokens.
 * GET    /api/tokens            list, without the tokens themselves
 * POST   /api/tokens            { name, scopes, expiresInDays } → the token, shown this once
 * DELETE /api/tokens?id=<id>    revoke
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth/middleware';
import { ApiTokenError, createApiToken, listApiTokens, revokeApiToken } from '@/lib/db/api-tokens';
import { logAudit } from '@/lib/audit';

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

export async function GET() {
  const user = await getAuthUser();
  if (!user) return unauthorized();
  return NextResponse.json(await listApiTokens(user._id.toString()));
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser();
  if (!user) return unauthorized();
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  try {
    const { token, record } = await createApiToken(user._id.toString(), body);
    await logAudit({
      actorId: user._id.toString(),
      actorEmail: user.email,
      action: 'token.create',
      target: record._id,
      details: { username: user.username, name: record.name, scopes: record.scopes, expiresAt: record.expiresAt },
    });
    return NextResponse.json({ token, record }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ApiTokenError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

export async function DELETE(req: NextRequest) {
  const user = await getAuthUser();
  if (!user) return unauthorized();
  const record = await revokeApiToken(user._id.toString(), req.nextUrl.searchParams.get('id') ?? '');
  if (!record) return NextResponse.json({ error: 'Token not found' }, { status: 404 });
  await logAudit({
    actorId: user._id.toString(),
    actorEmail: user.email,
    action: 'token.revoke',
    target: record._id,
    details: { username: user.username, name: record.name },
  });
  return NextResponse.json({ ok: true });
}
