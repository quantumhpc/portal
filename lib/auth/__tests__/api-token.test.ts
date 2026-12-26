import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { SqliteDb, newSqliteId } from "@/lib/db/sqlite-driver";

let db: SqliteDb;
vi.mock("@/lib/db/connection", () => ({
  getDb: async () => db,
  ensureIndexes: async () => {},
  newId: (id?: string) => newSqliteId(id),
}));
vi.mock("@/lib/log", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  return { log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, requestStore: new AsyncLocalStorage() };
});

// The browser session, when there is one.
let session: any = null;
vi.mock("next-auth", () => ({ getServerSession: async () => session }));
vi.mock("@/lib/auth/auth-options", () => ({ authOptions: {} }));

// What getent prints for the user; null = no such user.
let passwd: string | null;
const execFile = vi.fn((_cmd: string, _args: string[], _opts: object, cb: (err: Error | null, out: string) => void) =>
  passwd === null ? cb(new Error("exit 2"), "") : cb(null, passwd + "\n"));
vi.mock("child_process", async (original) => ({ ...(await original<object>()), execFile }));

vi.mock("@/lib/auth/hpc-config", () => ({ getHpcUserConfig: (u: any) => ({ uid: u.system.uid, gid: u.system.gid }) }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ mainConfig: { manager: "slurm" } }) }));
const managers = {
  jobListResult: vi.fn(async () => ({ ok: true, value: [] })),
  jobInfo: vi.fn(async () => ({})),
  jobFiles: vi.fn(async () => []),
  jobAction: vi.fn(async () => ({ message: "done" })),
  jobMove: vi.fn(async () => ({ message: "done" })),
  alterJob: vi.fn(async () => ({})),
  jobRetrieve: vi.fn(async () => ({ message: "done" })),
  queueList: vi.fn(async () => []),
  submitJob: vi.fn(async () => ({ jobId: "1" })),
};
vi.mock("@/lib/hpc/managers", () => managers);
const jobs = {
  getJobInfo: vi.fn(async () => []),
  deleteJobInfo: vi.fn(async () => "gone"),
  getJobResiduals: vi.fn(async () => ({})),
};
vi.mock("@/lib/db/jobs", () => jobs);

const { createApiToken, listApiTokens, revokeApiToken } = await import("@/lib/db/api-tokens");
const { authenticateToken } = await import("../api-token");
const tokensRoute = await import("@/app/api/tokens/route");
const managerJobs = await import("@/app/api/manager/jobs/route");
const jobsRoute = await import("@/app/api/jobs/route");
const queuesRoute = await import("@/app/api/manager/queues/route");
const submitRoute = await import("@/app/api/manager/submit/route");
const streamRoute = await import("@/app/api/jobs/[jobId]/output/stream/route");
const { default: middleware } = await import("@/middleware");

const ALL = ["jobs:read", "jobs:submit", "jobs:manage"];
let alice: string;

const newToken = async (scopes: string[] = ALL, userId = alice) =>
  (await createApiToken(userId, { name: "ci", scopes, expiresInDays: 30 })).token;

const request = (url: string, token?: string, init: { method?: string; body?: string } = {}) =>
  new NextRequest(`http://portal.test${url}`, { ...init, headers: token ? { authorization: `Bearer ${token}` } : {} });

beforeEach(async () => {
  vi.clearAllMocks();
  db = new SqliteDb(new Database(":memory:"));
  session = null;
  passwd = "alice:x:1000:1001:Alice:/home/alice:/bin/bash";
  alice = (await db.collection("users").insertOne({ username: "alice", admin: { isAdmin: true, active: true } })).insertedId;
});
afterEach(() => { vi.useRealTimers(); });

describe("stored tokens", () => {
  it("keep only the hash, and never list it", async () => {
    const token = await newToken();
    const [row] = await db.collection("api_tokens").find({}).toArray();
    expect(token).toMatch(/^qhpc_[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(row)).not.toContain(token.slice(5));
    const listed = JSON.stringify(await listApiTokens(alice));
    expect(listed).not.toContain(row.tokenHash);
    expect(listed).not.toContain("tokenHash");
  });

  it("belong to one user", async () => {
    await newToken();
    const [mine] = await listApiTokens(alice);
    expect(await listApiTokens("someone-else")).toEqual([]);
    expect(await revokeApiToken("someone-else", mine._id)).toBeNull();
    expect(await listApiTokens(alice)).toHaveLength(1);
  });

  it("need a name, known scopes and an expiry within a year", async () => {
    const ok = { name: "ci", scopes: ["jobs:read"], expiresInDays: 30 };
    await expect(createApiToken(alice, { ...ok, name: "  " })).rejects.toThrow(/name/);
    await expect(createApiToken(alice, { ...ok, scopes: [] })).rejects.toThrow(/permission/);
    await expect(createApiToken(alice, { ...ok, scopes: ["admin"] })).rejects.toThrow(/permission/);
    await expect(createApiToken(alice, { ...ok, scopes: ["toString"] })).rejects.toThrow(/permission/);
    for (const expiresInDays of [undefined, null, 0, -1, 1.5, 366, Infinity, "30"]) {
      await expect(createApiToken(alice, { ...ok, expiresInDays })).rejects.toThrow(/expiry/);
    }
  });
});

describe("authenticateToken", () => {
  it("returns the owner with the current system identity and no admin rights", async () => {
    const token = await newToken(["jobs:read"]);
    expect(await authenticateToken(token)).toMatchObject({
      _id: alice,
      username: "alice",
      admin: { isAdmin: false },
      system: { uid: 1000, gid: 1001, home: "/home/alice" },
      token: { name: "ci", scopes: ["jobs:read"] },
    });
    passwd = "alice:x:2000:2001::/new/home:/bin/bash";
    expect((await authenticateToken(token))?.system).toMatchObject({ uid: 2000, gid: 2001, home: "/new/home" });
  });

  it("refuses unknown and malformed tokens", async () => {
    const token = await newToken();
    const other = (token.at(-1) === "A" ? "B" : "A");
    for (const bad of ["", "qhpc_", token.slice(0, -1), token + "A", token.slice(0, -1) + other]) {
      expect(await authenticateToken(bad)).toBeNull();
    }
    // The stored hash is not a token.
    const [row] = await db.collection("api_tokens").find({}).toArray();
    expect(await authenticateToken(`qhpc_${row.tokenHash}`)).toBeNull();
  });

  it("refuses an expired token", async () => {
    const token = await newToken();
    vi.useFakeTimers({ now: Date.now() + 30 * 24 * 3600 * 1000 - 1000, toFake: ["Date"] });
    expect(await authenticateToken(token)).not.toBeNull();
    vi.setSystemTime(Date.now() + 2000);
    expect(await authenticateToken(token)).toBeNull();
  });

  it("refuses a record without a readable expiry", async () => {
    const token = await newToken();
    await db.collection("api_tokens").updateMany({}, { $unset: { expiresAt: 1 } });
    expect(await authenticateToken(token)).toBeNull();
  });

  it("refuses a revoked token, even when it is being used at that moment", async () => {
    const token = await newToken();
    const [row] = await listApiTokens(alice);
    await Promise.all([authenticateToken(token), revokeApiToken(alice, row._id), authenticateToken(token)]);
    expect(await authenticateToken(token)).toBeNull();
    expect(await listApiTokens(alice)).toEqual([]);
  });

  it("refuses a disabled or deleted user", async () => {
    const token = await newToken();
    await db.collection("users").updateOne({ _id: alice }, { $set: { "admin.active": false } });
    expect(await authenticateToken(token)).toBeNull();
    await db.collection("users").deleteOne({ _id: alice });
    // A new account with the same name does not inherit the token.
    await db.collection("users").insertOne({ username: "alice", admin: { isAdmin: false, active: true } });
    expect(await authenticateToken(token)).toBeNull();
  });

  it.each([
    ["uid 0", "alice:x:0:1001::/root:/bin/bash"],
    ["uid 00", "alice:x:00:1001::/root:/bin/bash"],
    ["an empty uid", "alice:x::1001::/home/alice:/bin/bash"],
    ["an empty gid", "alice:x:1000:::/home/alice:/bin/bash"],
    ["a uid that is not a number", "alice:x:-1:1001::/home/alice:/bin/bash"],
    ["a truncated entry", "alice"],
    ["empty output", ""],
    ["no system account", null],
  ])("refuses %s", async (_name, entry) => {
    const token = await newToken();
    passwd = entry;
    expect(await authenticateToken(token)).toBeNull();
  });

  it("never looks a user up by uid", async () => {
    const { insertedId } = await db.collection("users").insertOne({ username: "1000", admin: { active: true } });
    expect(await authenticateToken(await newToken(ALL, insertedId))).toBeNull();
    expect(execFile).not.toHaveBeenCalled();
  });

  it("records the last use at most once a minute", async () => {
    const token = await newToken();
    const lastUse = async () => (await listApiTokens(alice))[0].lastUsedAt?.getTime();
    expect(await lastUse()).toBeUndefined();
    await authenticateToken(token);
    const first = await lastUse();
    expect(first).toBeTypeOf("number");
    vi.useFakeTimers({ now: first! + 30_000, toFake: ["Date"] });
    await authenticateToken(token);
    expect(await lastUse()).toBe(first);
    vi.setSystemTime(first! + 61_000);
    await authenticateToken(token);
    expect(await lastUse()).toBe(first! + 61_000);
  });
});

describe("routes with a token", () => {
  const manager = (action: string) => (t: string) => managerJobs.GET(request(`/api/manager/jobs?action=${action}&jobId=1`, t));
  const portal = (action: string) => (t: string) => jobsRoute.GET(request(`/api/jobs?action=${action}&jobId=1`, t));
  const post = (body: object) => (t: string) =>
    managerJobs.POST(request("/api/manager/jobs", t, { method: "POST", body: JSON.stringify(body) }));

  const allowed: [string, string, (t: string) => Promise<Response>][] = [
    ...["list", "info", "full", "files"].map((a) => [`manager ${a}`, "jobs:read", manager(a)] as any),
    ...["cancel", "hold", "release"].map((a) => [`manager ${a}`, "jobs:manage", manager(a)] as any),
    ...["list", "info", "residuals"].map((a) => [`jobs ${a}`, "jobs:read", portal(a)] as any),
    ["queues", "jobs:read", (t) => queuesRoute.GET(request("/api/manager/queues", t))],
    ["submit", "jobs:submit", (t) => submitRoute.POST(request("/api/manager/submit", t, { method: "POST", body: "{}" }))],
  ];

  it.each(allowed)("%s needs %s and nothing else will do", async (_name, scope, call) => {
    expect((await call(await newToken([scope]))).status).toBe(200);
    vi.clearAllMocks();
    const res = await call(await newToken(ALL.filter((s) => s !== scope)));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain(scope);
    for (const fn of [...Object.values(managers), ...Object.values(jobs)]) expect(fn).not.toHaveBeenCalled();
  });

  it("output stream needs jobs:read", async () => {
    const call = (t: string) =>
      streamRoute.GET(request("/api/jobs/1/output/stream", t), { params: Promise.resolve({ jobId: "1" }) });
    expect((await call(await newToken(["jobs:read"]))).status).toBe(404); // past the check: no such job
    expect((await call(await newToken(["jobs:submit", "jobs:manage"]))).status).toBe(403);
  });

  const refused: [string, (t: string) => Promise<Response>][] = [
    ...["delete", "run", "rerun", "move", "constructor", ""].map((a) => [`manager "${a}"`, manager(a)] as any),
    ['jobs "delete"', portal("delete")],
    ["alter", post({ jobId: "1", action: "alter", jobName: "x" })],
    ["retrieve", post({ jobId: "1", destination: "/tmp" })],
  ];

  it.each(refused)("%s refuses every token", async (_name, call) => {
    expect((await call(await newToken(ALL))).status).toBe(403);
    for (const fn of [...Object.values(managers), ...Object.values(jobs)]) expect(fn).not.toHaveBeenCalled();
  });

  it("a bad token gets 401, even next to a valid session", async () => {
    session = { user: { id: alice, username: "alice", uid: 1000, gid: 1001 } };
    const res = await managerJobs.GET(request("/api/manager/jobs?action=list", "qhpc_wrong"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(managers.jobListResult).not.toHaveBeenCalled();
  });

  it("a session works as before, with or without a proxy's own bearer header", async () => {
    expect((await managerJobs.GET(request("/api/manager/jobs?action=list"))).status).toBe(401);
    session = { user: { id: alice, username: "alice", uid: 1000, gid: 1001 } };
    expect((await managerJobs.GET(request("/api/manager/jobs?action=delete&jobId=1"))).status).toBe(200);
    expect((await managerJobs.GET(request("/api/manager/jobs?action=list", "eyJhbGciOi.proxy.jwt"))).status).toBe(200);
  });
});

describe("/api/tokens", () => {
  const create = (body: object, token?: string) =>
    tokensRoute.POST(request("/api/tokens", token, { method: "POST", body: JSON.stringify(body) }));

  it("can't be used with a token", async () => {
    const token = await newToken();
    const [row] = await listApiTokens(alice);
    expect((await tokensRoute.GET()).status).toBe(401);
    expect((await create({ name: "x", scopes: ALL, expiresInDays: 1 }, token)).status).toBe(401);
    expect((await tokensRoute.DELETE(request(`/api/tokens?id=${row._id}`, token, { method: "DELETE" }))).status).toBe(401);
    expect(await listApiTokens(alice)).toHaveLength(1);
  });

  it("writes creating and revoking to the audit log, without the token", async () => {
    session = { user: { id: alice, username: "alice", uid: 1000, gid: 1001 } };
    const res = await create({ name: "nightly", scopes: ["jobs:read"], expiresInDays: 7 });
    expect(res.status).toBe(201);
    const { token, record } = await res.json();
    expect((await tokensRoute.DELETE(request(`/api/tokens?id=${record._id}`, undefined, { method: "DELETE" }))).status).toBe(200);
    expect((await tokensRoute.DELETE(request(`/api/tokens?id=${record._id}`, undefined, { method: "DELETE" }))).status).toBe(404);

    const audit = await db.collection("audit").find({}).toArray();
    expect(audit.map((a) => [a.action, a.actorId, a.target, a.details.name])).toEqual(
      expect.arrayContaining([["token.create", alice, record._id, "nightly"], ["token.revoke", alice, record._id, "nightly"]])
    );
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(JSON.stringify(audit)).not.toContain("tokenHash");
  });

  it("answers bad input with 400", async () => {
    session = { user: { id: alice, username: "alice", uid: 1000, gid: 1001 } };
    expect((await create({ name: "", scopes: ["jobs:read"], expiresInDays: 7 })).status).toBe(400);
    expect((await tokensRoute.POST(request("/api/tokens", undefined, { method: "POST", body: "nope" }))).status).toBe(400);
  });
});

describe("middleware", () => {
  const run = async (url: string, token?: string) => (await middleware(request(url, token), {} as any)) as NextResponse;

  it("lets a token through to listed routes only", async () => {
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
    expect((await run("/api/manager/jobs?action=list", "qhpc_x")).headers.get("x-middleware-next")).toBe("1");
    expect((await run("/api/jobs/12/output/stream", "qhpc_x")).headers.get("x-middleware-next")).toBe("1");
    for (const url of ["/api/admin/users", "/api/tokens", "/api/data/tree", "/api/profile", "/api/jobs/link", "/api/jobs/a/b/output/stream"]) {
      expect((await run(url, "qhpc_x")).status).toBe(403);
    }
    // Pages, and requests without a portal token, still go to sign-in.
    expect((await run("/dashboard", "qhpc_x")).status).toBe(307);
    expect((await run("/api/manager/jobs?action=list")).status).toBe(307);
    expect((await run("/api/manager/jobs?action=list", "other")).status).toBe(307);
    vi.unstubAllEnvs();
  });
});

describe("route files", () => {
  const api = path.join(process.cwd(), "app/api");
  const files = (fs.readdirSync(api, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts"));

  it("take tokens only where token-scopes.ts lists the path", async () => {
    const { acceptsTokens } = await import("../token-scopes");
    for (const f of files) {
      const url = "/api/" + path.dirname(f).replace(/\[+[^\]]*\]+/g, "x");
      const takesTokens = fs.readFileSync(path.join(api, f), "utf8").includes("getApiUser");
      expect([f, takesTokens]).toEqual([f, acceptsTokens(url)]);
    }
  });
});
