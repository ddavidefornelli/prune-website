import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { as, backendDb } from "./helpers/backend-db.mjs";

const owner = "11111111-1111-4111-8111-111111111111";
const friend = "22222222-2222-4222-8222-222222222222";
const guest = "33333333-3333-4333-8333-333333333333";
const task = "44444444-4444-4444-8444-444444444444";

const list = async (db, action, args = {}, zone = "UTC") =>
  (await db.query("select public.planner_list($1, $2::jsonb, $3) as result", [action, JSON.stringify(args), zone])).rows[0].result;
const agents = async (db, action, args = {}) =>
  (await db.query("select public.planner_agents($1, $2::jsonb) as result", [action, JSON.stringify(args)])).rows[0].result;
/** What the agent-mcp function does: no caller claims, a key. */
async function agent(db, key, action, args = {}) {
  await as(db, null);
  return (await db.query("select public.planner_agent_call($1, $2, $3::jsonb) as result", [key, action, JSON.stringify(args)])).rows[0].result;
}
const code = (expected) => (error) => error.code === expected;

async function fixture() {
  const db = await backendDb();
  await db.query("insert into auth.users(id, email) values ($1, 'owner@example.test'), ($2, 'friend@example.test')", [owner, friend]);
  await db.query("insert into auth.users(id, is_anonymous) values ($1, true)", [guest]);
  return db;
}

const save = (title, extra = {}) => ({ id: task, title, done: false, createdAt: Date.now(), updatedAt: Date.now(), ...extra });

test("a key is shown once, stored as a hash, listed without it and revocable", async () => {
  const db = await fixture();
  await as(db, owner);
  const made = await agents(db, "create", { name: "  Claude  " });
  assert.match(made.key, /^prune_[0-9a-f]{64}$/);
  assert.equal(made.name, "Claude");
  const stored = (await db.query("select encode(key_hash, 'hex') as hash from public.planner_agent_keys")).rows[0].hash;
  assert.equal(stored.length, 64);
  assert.ok(!stored.includes(made.key.slice(6)));
  const { agents: listed } = await agents(db, "list");
  assert.deepEqual(listed.map((a) => [a.id, a.name, a.lastUsedAt]), [[made.id, "Claude", null]]);
  assert.equal("key" in listed[0], false);

  await agent(db, made.key, "sync");
  await as(db, owner);
  assert.equal(typeof (await agents(db, "list")).agents[0].lastUsedAt, "number");

  // Someone else cannot revoke it.
  await as(db, friend);
  await agents(db, "revoke", { id: made.id });
  await as(db, owner);
  assert.equal((await agents(db, "list")).agents.length, 1);
  assert.deepEqual((await agents(db, "revoke", { id: made.id })).agents, []);
  await assert.rejects(agent(db, made.key, "sync"), code("PT401"));
});

test("an agent reads and changes its owner's tasks, in Personal and shared spaces", async () => {
  const db = await fixture();
  await as(db, owner);
  await list(db, "sync", { save: [save("Book flights")] });
  const { space, token } = await list(db, "create", { name: "Trip" });
  await as(db, friend);
  await list(db, "join", { token });
  await as(db, owner);
  const { key } = await agents(db, "create", { name: "Claude" });

  const personal = await agent(db, key, "sync");
  assert.deepEqual(personal.tasks.map((t) => t.title), ["Book flights"]);
  assert.deepEqual(personal.spaces.map((s) => s.kind), ["personal", "group"]);

  await agent(db, key, "sync", { space, save: [save("Pack", { notes: "Passport", startAt: Date.UTC(2026, 11, 20, 9), minutes: 30 })] });
  await as(db, friend);
  const seen = await list(db, "sync", { space });
  assert.deepEqual(seen.tasks.map((t) => [t.title, t.notes, t.minutes]), [["Pack", "Passport", 30]]);
  // The friend's own Personal list is out of the owner's agent's reach.
  await assert.rejects(agent(db, key, "sync", { space: friend }), code("PT404"));
});

test("agents only read and change tasks; bad keys are refused", async () => {
  const db = await fixture();
  await as(db, owner);
  const { key } = await agents(db, "create", {});
  for (const action of ["erase", "share", "join", "create", "leave", "rename", "people"]) {
    await assert.rejects(agent(db, key, action), code("PT400"), action);
  }
  await assert.rejects(agent(db, "prune_" + "0".repeat(64), "sync"), code("PT401"));
  await assert.rejects(agent(db, "not a key", "sync"), code("PT401"));
  await assert.rejects(agent(db, null, "sync"), code("PT401"));
});

test("the agent keeps the owner's time zone", async () => {
  const db = await fixture();
  await as(db, owner);
  await list(db, "sync", {}, "Europe/Rome");
  const { key } = await agents(db, "create", {});
  await db.query("update public.planner_email_reminders set last_seen_at = now() - interval '2 hours'");
  await agent(db, key, "sync");
  const zone = (await db.query("select timezone from public.planner_email_reminders where user_id = $1", [owner])).rows[0].timezone;
  assert.equal(zone, "Europe/Rome");
});

test("guests can connect agents; Delete everything removes the keys", async () => {
  const db = await fixture();
  await as(db, guest, { is_anonymous: true });
  await list(db, "sync", { save: [save("Call mum")] });
  const { key } = await agents(db, "create", { name: "Cursor" });
  assert.deepEqual((await agent(db, key, "sync")).tasks.map((t) => t.title), ["Call mum"]);
  await as(db, guest, { is_anonymous: true });
  await list(db, "erase");
  assert.equal((await db.query("select count(*)::int as n from public.planner_agent_keys")).rows[0].n, 0);
  await assert.rejects(agent(db, key, "sync"), code("PT401"));
});

test("at most 10 keys; nobody signed out makes one; the functions are not public", async () => {
  const db = await fixture();
  await as(db, owner);
  for (let i = 0; i < 10; i++) await agents(db, "create", { name: `A${i}` });
  await assert.rejects(agents(db, "create", {}), code("PT409"));
  await as(db, null);
  await assert.rejects(agents(db, "list"), code("PT401"));
  const grants = (
    await db.query(`select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as authed
      from pg_proc p where p.proname in ('planner_agents', 'planner_agent_call', 'planner_agent_register', 'planner_agent_exchange', 'planner_agent_new_key') order by p.proname`)
  ).rows;
  assert.deepEqual(grants, [
    { proname: "planner_agent_call", anon: false, authed: false },
    { proname: "planner_agent_exchange", anon: false, authed: false },
    { proname: "planner_agent_new_key", anon: false, authed: false },
    { proname: "planner_agent_register", anon: false, authed: false },
    { proname: "planner_agents", anon: false, authed: true },
  ]);
});


const challengeOf = (verifier) => createHash("sha256").update(verifier).digest("base64url");
const service = async (db, sql, params) => {
  await as(db, null);
  return (await db.query(sql, params)).rows[0].r;
};
const register = (db, name, uris) =>
  service(db, "select public.planner_agent_register($1, $2::jsonb) as r", [name, JSON.stringify(uris)]);
async function exchange(db, code, client, redirect, verifier) {
  const answer = await service(db, "select public.planner_agent_exchange($1, $2, $3, $4) as r", [code, client, redirect, verifier]);
  if (answer.error) throw new Error(answer.error);
  return answer;
}

test("OAuth: an app registers, the person allows it, and its code becomes a key once", async () => {
  const db = await fixture();
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const app = await register(db, "Claude", [redirect]);
  assert.match(app.client_id, /^prune-[0-9a-f]{32}$/);
  const verifier = "v".repeat(20) + "-._~" + "x".repeat(30);

  await as(db, owner);
  assert.deepEqual(await agents(db, "client", { client: app.client_id, redirect }), { name: "Claude" });
  await assert.rejects(agents(db, "client", { client: app.client_id, redirect: "https://evil.example/cb" }), code("PT404"));
  const { code: grant } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });

  // Wrong verifier, app or address: refused, and the code is spent.
  await assert.rejects(exchange(db, grant, app.client_id, redirect, "w".repeat(50)), (e) => e.message === "invalid_grant");
  await assert.rejects(exchange(db, grant, app.client_id, redirect, verifier), (e) => e.message === "invalid_grant");

  await as(db, owner);
  const { code: again } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });
  await assert.rejects(exchange(db, again, "prune-other", redirect, verifier), (e) => e.message === "invalid_grant");
  await as(db, owner);
  const { code: third } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });
  const { key } = await exchange(db, third, app.client_id, redirect, verifier);
  assert.match(key, /^prune_[0-9a-f]{64}$/);
  assert.equal((await agent(db, key, "sync")).spaces[0].kind, "personal");

  // Connecting the same app again replaces its key.
  await as(db, owner);
  const { code: fourth } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });
  const { key: newer } = await exchange(db, fourth, app.client_id, redirect, verifier);
  await as(db, owner);
  assert.deepEqual((await agents(db, "list")).agents.map((a) => a.name), ["Claude"]);
  await assert.rejects(agent(db, key, "sync"), code("PT401"));
  await agent(db, newer, "sync");
});

test("OAuth: codes expire; redirect addresses are checked at registration", async () => {
  const db = await fixture();
  for (const uri of ["http://localhost:3334/callback", "http://127.0.0.1/cb", "cursor://anysphere.cursor-retrieval/oauth/callback", "vscode://cb/x"]) {
    await register(db, "ok", [uri]);
  }
  for (const uri of ["javascript:alert(1)", "http://example.com/cb", "https://x.test/cb#frag", "data:text/html,x", "file:///etc", "https://"]) {
    await assert.rejects(register(db, "bad", [uri]), (e) => e.message === "invalid_redirect_uri", uri);
  }
  await assert.rejects(register(db, "none", []), (e) => e.message === "invalid_redirect_uri");
  const redirect = "http://localhost:1/cb";
  const app = await register(db, "\u0007Claude Code\n", [redirect]);
  assert.equal(app.client_name, "Claude Code");
  const verifier = "a".repeat(43);
  await as(db, owner);
  const { code: grant } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });
  await db.query("update public.planner_agent_codes set expires_at = now() - interval '1 second'");
  await assert.rejects(exchange(db, grant, app.client_id, redirect, verifier), (e) => e.message === "invalid_grant");
  await as(db, owner);
  await assert.rejects(agents(db, "authorize", { client: app.client_id, redirect, challenge: "short" }), code("PT400"));
});

test("OAuth: an 11th app replaces the connection used least recently", async () => {
  const db = await fixture();
  const verifier = "b".repeat(43);
  for (let i = 0; i < 11; i++) {
    const redirect = `https://app${i}.example/cb`;
    const app = await register(db, `App ${i}`, [redirect]);
    await as(db, owner);
    const { code: grant } = await agents(db, "authorize", { client: app.client_id, redirect, challenge: challengeOf(verifier) });
    await exchange(db, grant, app.client_id, redirect, verifier);
  }
  await as(db, owner);
  const names = (await agents(db, "list")).agents.map((a) => a.name);
  assert.equal(names.length, 10);
  assert.ok(!names.includes("App 0"));
});
