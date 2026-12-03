import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { AgentBackendError } from "../server/agent/mcp.ts";
import { AgentServer } from "../server/agent/server.ts";
import { as, backendDb } from "./helpers/backend-db.mjs";

const owner = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "https://www.prune.win";

/** The agent-mcp function's backend, against a real database. */
const databaseBackend = (db) => {
  const run = async (sql, params) => {
    await as(db, null);
    return (await db.query(sql, params)).rows[0].r;
  };
  return {
    async call(key, action, args) {
      try {
        return await run("select public.planner_agent_call($1, $2, $3::jsonb) as r", [key, action, JSON.stringify(args)]);
      } catch (error) {
        if (error.code === "PT401") throw new AgentBackendError("unauthorized", error.message);
        throw new AgentBackendError("refused", error.message);
      }
    },
    async register(name, uris) {
      try {
        return await run("select public.planner_agent_register($1, $2::jsonb) as r", [name, JSON.stringify(uris)]);
      } catch (error) {
        if (error.code === "PT400") return null;
        throw error;
      }
    },
    async exchange(code, client, redirect, verifier) {
      try {
        return (await run("select public.planner_agent_exchange($1, $2, $3, $4) as r", [code, client, redirect, verifier])).key ?? null;
      } catch (error) {
        if (error.code === "PT400") return null;
        throw error;
      }
    },
  };
};

async function fixture() {
  const db = await backendDb();
  await db.query("insert into auth.users(id, email) values ($1, 'o@example.test')", [owner]);
  const server = new AgentServer({ backend: databaseBackend(db), origin: ORIGIN });
  const fetchAt = (path, init = {}) => server.handle(new Request(`https://project.supabase.co/agent-mcp${path}`, init));
  return { db, server, fetchAt };
}

test("paths under the function and under the website route the same", () => {
  assert.equal(AgentServer.route("/agent-mcp"), "");
  assert.equal(AgentServer.route("/agent-mcp/"), "");
  assert.equal(AgentServer.route("/functions/v1/agent-mcp/mcp"), "");
  assert.equal(AgentServer.route("/agent-mcp/oauth/token"), "/oauth/token");
  assert.equal(AgentServer.route("/agent-mcp/.well-known/oauth-protected-resource/mcp"), "/.well-known/oauth-protected-resource/mcp");
});

test("an MCP client finds, registers, gets allowed and connects, the way Claude does", async () => {
  const { db, fetchAt } = await fixture();

  // 1. No key: a 401 that points to the resource metadata.
  const first = await fetchAt("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) });
  assert.equal(first.status, 401);
  assert.equal(first.headers.get("www-authenticate"), `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  assert.equal(first.headers.get("access-control-allow-origin"), "*");

  // 2. Discovery.
  const resource = await (await fetchAt("/.well-known/oauth-protected-resource/mcp")).json();
  assert.deepEqual([resource.resource, resource.authorization_servers], [`${ORIGIN}/mcp`, [ORIGIN]]);
  const meta = await (await fetchAt("/.well-known/oauth-authorization-server")).json();
  assert.deepEqual(
    [meta.issuer, meta.authorization_endpoint, meta.token_endpoint, meta.registration_endpoint, meta.code_challenge_methods_supported],
    [ORIGIN, `${ORIGIN}/connect`, `${ORIGIN}/oauth/token`, `${ORIGIN}/oauth/register`, ["S256"]],
  );

  // 3. Registration.
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const registered = await fetchAt("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code"] }),
  });
  assert.equal(registered.status, 201);
  const app = await registered.json();
  assert.equal(app.token_endpoint_auth_method, "none");

  // 4. The person taps Allow on /connect (planner_agents 'authorize').
  const verifier = "q".repeat(64);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await as(db, owner);
  const { code } = (await db.query("select public.planner_agents('authorize', $1::jsonb) as r", [JSON.stringify({ client: app.client_id, redirect, challenge })])).rows[0].r;

  // 5. Token, as a form.
  const form = (fields) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  const token = await (await fetchAt("/oauth/token", form({ grant_type: "authorization_code", code, client_id: app.client_id, redirect_uri: redirect, code_verifier: verifier }))).json();
  assert.equal(token.token_type, "Bearer");
  const spent = await fetchAt("/oauth/token", form({ grant_type: "authorization_code", code, client_id: app.client_id, redirect_uri: redirect, code_verifier: verifier }));
  assert.deepEqual([spent.status, (await spent.json()).error], [400, "invalid_grant"]);

  // 6. Connected.
  const listed = await fetchAt("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.access_token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_spaces", arguments: {} } }),
  });
  assert.deepEqual((await listed.json()).result.structuredContent.spaces.map((s) => s.name), ["Personal"]);
});

test("bad registrations and token requests get OAuth errors", async () => {
  const { fetchAt } = await fixture();
  const post = (path, body) => fetchAt(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await (await post("/oauth/register", { redirect_uris: ["javascript:alert(1)"] })).json()).error, "invalid_redirect_uri");
  assert.equal((await (await post("/oauth/register", {})).json()).error, "invalid_redirect_uri");
  assert.equal((await (await post("/oauth/token", { grant_type: "refresh_token" })).json()).error, "unsupported_grant_type");
  assert.equal((await (await post("/oauth/token", { grant_type: "authorization_code" })).json()).error, "invalid_request");
  assert.equal((await fetchAt("/nope")).status, 404);
  assert.equal((await fetchAt("/oauth/token", { method: "OPTIONS" })).status, 204);
});
