/**
 * Per-user API tokens. The token itself is shown once and never stored, only
 * its SHA-256 hash. Tokens carry 256 random bits, so a plain hash is enough.
 *
 * Revoking deletes the record. On SQLite an update rewrites the whole document,
 * so a "revoked" flag could be lost to a last-use update running at the same
 * time. A deleted record can't come back.
 */

import crypto from 'crypto';
import { getDb, ensureIndexes, newId } from './connection';
import { isTokenScope, MAX_EXPIRY_DAYS, TOKEN_PREFIX, type TokenScope } from '@/lib/auth/token-scopes';

const COLLECTION = 'api_tokens';
const MAX_PER_USER = 20;
const DAY_MS = 24 * 3600 * 1000;
/** Last use is kept to the minute, so a busy client doesn't write on every call. */
const TOUCH_MS = 60 * 1000;

ensureIndexes(COLLECTION, { tokenHash: 1 });
ensureIndexes(COLLECTION, { userId: 1 });

/** A token as shown to its owner. Never includes the hash. */
export interface ApiToken {
  _id: string;
  userId: string;
  name: string;
  scopes: TokenScope[];
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
}

export class ApiTokenError extends Error {}

const ID = /^[0-9a-f]{24}$/;
const TOKEN = new RegExp(`^${TOKEN_PREFIX}[A-Za-z0-9_-]{43}$`);

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

const show = (r: any): ApiToken => ({
  _id: String(r._id),
  userId: r.userId,
  name: r.name,
  scopes: Array.isArray(r.scopes) ? r.scopes.filter(isTokenScope) : [],
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  lastUsedAt: r.lastUsedAt ?? null,
});

export async function listApiTokens(userId: string): Promise<ApiToken[]> {
  const db = await getDb();
  const rows = await db.collection(COLLECTION).find({ userId }).sort({ createdAt: -1 }).toArray();
  return rows.map(show);
}

/** Create a token. `token` in the result is the only copy. */
export async function createApiToken(
  userId: string,
  input: { name: unknown; scopes: unknown; expiresInDays: unknown },
): Promise<{ token: string; record: ApiToken }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) throw new ApiTokenError('Give the token a name (80 characters at most)');
  if (!Array.isArray(input.scopes) || input.scopes.length === 0) throw new ApiTokenError('Pick at least one permission');
  if (!input.scopes.every(isTokenScope)) throw new ApiTokenError('Unknown permission');
  const days = input.expiresInDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    throw new ApiTokenError(`The expiry must be between 1 and ${MAX_EXPIRY_DAYS} days`);
  }

  const db = await getDb();
  const col = db.collection(COLLECTION);
  if ((await col.countDocuments({ userId })) >= MAX_PER_USER) {
    throw new ApiTokenError(`You already have ${MAX_PER_USER} tokens; revoke one first`);
  }
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const createdAt = new Date();
  const doc = {
    _id: newId(),
    userId,
    name,
    scopes: [...new Set(input.scopes)],
    tokenHash: hash(token),
    createdAt,
    expiresAt: new Date(createdAt.getTime() + days * DAY_MS),
    lastUsedAt: null,
  };
  await col.insertOne(doc);
  return { token, record: show(doc) };
}

/** Delete one of the user's tokens. Returns it, or null when the user has no such token. */
export async function revokeApiToken(userId: string, id: string): Promise<ApiToken | null> {
  if (!ID.test(id)) return null;
  const db = await getDb();
  const row = await db.collection(COLLECTION).findOneAndDelete({ _id: newId(id), userId });
  return row ? show(row) : null;
}

/** The stored record for a token that exists and has not expired, else null. */
export async function findApiToken(token: string): Promise<ApiToken | null> {
  if (!TOKEN.test(token)) return null;
  const db = await getDb();
  const row = await db.collection(COLLECTION).findOne({ tokenHash: hash(token) });
  if (!row) return null;
  // A record without a readable expiry counts as expired.
  if (!(row.expiresAt instanceof Date) || !(row.expiresAt.getTime() > Date.now())) return null;
  return show(row);
}

export async function touchApiToken(record: ApiToken): Promise<void> {
  const now = new Date();
  if (record.lastUsedAt && now.getTime() - record.lastUsedAt.getTime() < TOUCH_MS) return;
  const db = await getDb();
  await db.collection(COLLECTION).updateOne({ _id: newId(record._id) }, { $set: { lastUsedAt: now } });
}
