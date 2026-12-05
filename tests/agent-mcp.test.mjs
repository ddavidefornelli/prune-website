import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentBackendError, AgentMcpEndpoint } from "../server/agent/mcp.ts";
import { as, backendDb } from "./helpers/backend-db.mjs";

const owner = "11111111-1111-4111-8111-111111111111";
const friend = "22222222-2222-4222-8222-222222222222";

/** The agent-mcp function's backend, against a real database. */
const databaseBackend = (db) => ({
  async call(key, action, args) {
    await as(db, null);
    try {
      return (await db.query("select public.planner_agent_call($1, $2, $3::jsonb) as r", [key, action, JSON.stringify(args)])).rows[0].r;
    } catch (error) {
      if (error.code === "PT401") throw new AgentBackendError("unauthorized", error.message);
      if (/^PT4/.test(error.code)) throw new AgentBackendError("refused", error.message);
      throw new AgentBackendError("failed", "x");
    }
  },
});

async function fixture() {
  const db = await backendDb();
  await db.query("insert into auth.users(id, email) values ($1, 'o@example.test'), ($2, 'f@example.test')", [owner, friend]);
  await as(db, owner);
  const { key } = (await db.query("select public.planner_agents('create', '{}') as r")).rows[0].r;
  const { space, token } = (await db.query(`select public.planner_list('create', '{"name":"Trip"}') as r`)).rows[0].r;
  await as(db, friend);
  await db.query("select public.planner_list('join', $1::jsonb)", [JSON.stringify({ token })]);
  const mcp = new AgentMcpEndpoint({ backend: databaseBackend(db) });
  let next = 1;
  const post = (body, auth = key) =>
    mcp.handle(
      new Request("https://x.test/functions/v1/agent-mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: JSON.stringify(body),
      }),
    );
  const rpc = async (method, params) => {
    const response = await post({ jsonrpc: "2.0", id: next++, method, params });
    assert.equal(response.status, 200);
    return response.json();
  };
  const tool = async (name, args = {}) => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    return result.isError ? { error: result.content[0].text } : result.structuredContent;
  };
  return { db, key, space, post, rpc, tool };
}

test("initialize, tools/list and notifications speak MCP", async () => {
  const { post, rpc } = await fixture();
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.equal((await rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-11-25");
  const accepted = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(accepted.status, 202);
  const { result } = await rpc("tools/list");
  assert.deepEqual(result.tools.map((t) => t.name), ["list_spaces", "list_tasks", "add_task", "update_task", "delete_task"]);
  assert.equal((await rpc("nope")).error.code, -32601);
  assert.deepEqual((await rpc("ping")).result, {});
});

test("a missing, malformed or removed key is a 401", async () => {
  const { db, post } = await fixture();
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
  assert.equal((await post(init, null)).status, 401);
  assert.equal((await post(init, "abc")).status, 401);
  await as(db, owner);
  await db.query("delete from public.planner_agent_keys");
  const removed = await post(init);
  assert.equal(removed.status, 401);
  assert.match(removed.headers.get("www-authenticate"), /^Bearer /);
  const get = await new AgentMcpEndpoint({ backend: databaseBackend(db) }).handle(new Request("https://x.test/", { method: "GET" }));
  assert.equal(get.status, 405);
});

test("an agent plans, changes, ticks and deletes tasks across spaces", async () => {
  const { db, space, tool } = await fixture();
  const { spaces } = await tool("list_spaces");
  assert.deepEqual(spaces.map((s) => [s.name, s.shared, s.people]), [["Personal", false, 1], ["Trip", true, 2]]);

  const { task } = await tool("add_task", { title: " Book flights ", space: "trip", start: "2099-12-20T09:00:00+01:00", minutes: 45, notes: "Window seat" });
  assert.deepEqual([task.title, task.start, task.minutes, task.notes, task.done], ["Book flights", "2099-12-20T08:00:00.000Z", 45, "Window seat", false]);

  // The friend sees it in the shared space, as their browser would.
  await as(db, friend);
  const seen = (await db.query("select public.planner_list('sync', $1::jsonb) as r", [JSON.stringify({ space })])).rows[0].r;
  assert.deepEqual(seen.tasks.map((t) => t.title), ["Book flights"]);

  const moved = await tool("update_task", { id: task.id, space, start: null, title: "Book cheap flights" });
  assert.deepEqual([moved.task.title, moved.task.start, moved.task.notes], ["Book cheap flights", null, "Window seat"]);
  const ticked = await tool("update_task", { id: task.id, space: "Trip", done: true });
  assert.equal(ticked.task.done, true);
  assert.ok(ticked.task.doneAt);
  assert.deepEqual((await tool("list_tasks", { space: "Trip" })).tasks, []);
  assert.equal((await tool("list_tasks", { space: "Trip", include_done: true })).tasks.length, 1);

  await tool("add_task", { title: "Call mum" });
  const personal = await tool("list_tasks");
  assert.deepEqual([personal.space, personal.tasks.map((t) => t.title)], ["Personal", ["Call mum"]]);
  const gone = await tool("delete_task", { id: personal.tasks[0].id });
  assert.equal(gone.deleted.title, "Call mum");
  assert.deepEqual((await tool("list_tasks")).tasks, []);
});

test("mistakes come back as tool errors the agent can fix", async () => {
  const { tool } = await fixture();
  assert.match((await tool("add_task", {})).error, /title/);
  assert.match((await tool("add_task", { title: "x", start: "tomorrow 9am" })).error, /ISO 8601/);
  assert.match((await tool("add_task", { title: "x", start: "2026-12-20T09:00:00" })).error, /offset/);
  // Never on a day already gone, in the start's own offset.
  assert.match((await tool("add_task", { title: "x", start: "2020-01-01T09:00:00+01:00" })).error, /day before today/);
  assert.match((await tool("add_task", { title: "x", minutes: 5 })).error, /minutes/);
  assert.match((await tool("list_tasks", { space: "Work" })).error, /No space "Work"\. Spaces: "Personal"/);
  assert.match((await tool("update_task", { id: "nope" })).error, /task id/);
  assert.match((await tool("delete_task", { id: "44444444-4444-4444-8444-444444444444" })).error, /No task/);
  assert.match((await tool("list_tasks", { space: "44444444-4444-4444-8444-444444444444" })).error, /No space/);
});

test("too large or unreadable requests are refused", async () => {
  const { post } = await fixture();
  const big = await post({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(70_000) } });
  assert.equal(big.status, 413);
  const wrong = await post({ id: 1, method: "ping" });
  assert.equal((await wrong.json()).error.code, -32600);
});
