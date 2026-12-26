/**
 * Turn an API token into the user it belongs to.
 *
 * The token record holds only the owner's id. Whether the account is active and
 * its uid, gid and home are read again on every call, so a change takes effect
 * on the next request.
 */

import { execFile } from "child_process";
import { getDb, newId } from "@/lib/db/connection";
import { findApiToken, touchApiToken } from "@/lib/db/api-tokens";
import type { AuthenticatedUser, SystemUser } from "@/lib/db/models/user";
import { log } from "@/lib/log";
import type { TokenScope } from "./token-scopes";

export interface TokenUser extends AuthenticatedUser {
  token: { id: string; name: string; scopes: TokenScope[] };
}

/**
 * System account of a token's owner. Async, since it runs on every token call.
 * Unlike getSystemUser() it has no uid or gid fallback: an incomplete entry and
 * uid 0 are both refused.
 */
export async function lookupTokenAccount(username: string): Promise<SystemUser> {
  // getent reads a number as a uid, not as a name.
  if (/^\s*[+-]?\d+\s*$/.test(username)) throw new Error("numeric username");
  const line = await new Promise<string>((resolve, reject) => {
    execFile("getent", ["passwd", "--", username], { encoding: "utf8", timeout: 5000 }, (err, stdout) =>
      err ? reject(new Error("no system account")) : resolve(stdout.trim())
    );
  });
  const [name, , uid, gid, , home, shell] = line.split(":");
  if (!name || !/^\d+$/.test(uid ?? "") || !/^\d+$/.test(gid ?? "")) throw new Error("incomplete system account");
  if (Number(uid) === 0) throw new Error("uid 0 can't use API tokens");
  return {
    username: name,
    uid: Number(uid),
    gid: Number(gid),
    home: home || `/home/${name}`,
    shell: shell || "/bin/sh",
  };
}

/** The owner of a valid token, or null. Callers must still check the scope. */
export async function authenticateToken(token: string): Promise<TokenUser | null> {
  const record = await findApiToken(token);
  if (!record) return null;

  const refuse = (reason: string) => {
    log.warn({ tokenId: record._id, userId: record.userId, reason }, "API token refused");
    return null;
  };

  const db = await getDb();
  const dbUser = await db.collection("users").findOne({ _id: newId(record.userId) });
  if (!dbUser?.username) return refuse("no portal account");
  if (!dbUser.admin?.active) return refuse("account is not active");

  let system: SystemUser;
  try {
    system = await lookupTokenAccount(dbUser.username);
  } catch (err) {
    return refuse((err as Error).message);
  }

  // Losing a last-use date must not fail the request.
  await touchApiToken(record).catch((err) => log.error({ err }, "API token: last use not saved"));

  return {
    _id: String(dbUser._id),
    username: dbUser.username,
    displayName: dbUser.displayName || dbUser.username,
    email: dbUser.email || undefined,
    admin: { isAdmin: false, active: true }, // tokens never carry admin rights
    system,
    token: { id: record._id, name: record.name, scopes: record.scopes },
  };
}
