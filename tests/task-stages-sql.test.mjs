import assert from "node:assert/strict";
import { test } from "node:test";
import { as, backendDb, migration } from "./helpers/backend-db.mjs";

const owner = "11111111-1111-4111-8111-111111111111";
const friend = "22222222-2222-4222-8222-222222222222";
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.now() - 60_000;
const task = (n, fields = {}) => ({
  id: id(n),
  title: `Task ${n}`,
  done: false,
  createdAt: NOW + n,
  updatedAt: NOW + n,
  doneAt: null,
  ...fields,
});
const call = async (db, action, args = {}) =>
  (
    await db.query(
      "select public.planner_list($1, $2::jsonb, 'UTC') as result",
      [action, JSON.stringify(args)],
    )
  ).rows[0].result;

async function fixture() {
  const db = await backendDb();
  await db.query(
    `insert into auth.users(id, email, raw_user_meta_data) values
      ($1, 'owner@example.test', '{"full_name": "Alice Rossi"}'), ($2, 'bob@example.test', null)`,
    [owner, friend],
  );
  await as(db, owner);
  const { space, token } = await call(db, "create", { name: "Trip" });
  await as(db, friend);
  await call(db, "join", { token });
  await as(db, owner);
  return { db, space };
}

test("whoever adds a task owns it, whatever the browser claims", async () => {
  const { db, space } = await fixture();
  const added = await call(db, "sync", {
    space,
    save: [task(1, { owner: friend })],
  });
  assert.equal(added.tasks[0].owner, owner);
  assert.equal(added.tasks[0].doingAt, null);
});

test("starting a task makes it doing and hands it to whoever started it; done and back to not done", async () => {
  const { db, space } = await fixture();
  await call(db, "sync", { space, save: [task(1)] });
  await as(db, friend);
  const doing = await call(db, "sync", {
    space,
    save: [task(1, { doingAt: NOW + 5, updatedAt: NOW + 5 })],
  });
  assert.deepEqual(
    [doing.tasks[0].owner, doing.tasks[0].doingAt, doing.tasks[0].done],
    [friend, NOW + 5, false],
  );
  // Finishing keeps the owner.
  await as(db, owner);
  const done = await call(db, "sync", {
    space,
    save: [
      task(1, {
        doingAt: NOW + 5,
        done: true,
        doneAt: NOW + 6,
        updatedAt: NOW + 6,
      }),
    ],
  });
  assert.deepEqual([done.tasks[0].owner, done.tasks[0].done], [friend, true]);
  // Back to not done: no longer started.
  const reopened = await call(db, "sync", {
    space,
    save: [task(1, { doingAt: null, updatedAt: NOW + 7 })],
  });
  assert.deepEqual(
    [
      reopened.tasks[0].doingAt,
      reopened.tasks[0].done,
      reopened.tasks[0].owner,
    ],
    [null, false, friend],
  );
  await assert.rejects(
    call(db, "sync", { space, save: [task(2, { doingAt: "soon" })] }),
    (error) => error.code === "PT400",
  );
});

test("anyone takes a task as theirs; a stale save never takes it back", async () => {
  const { db, space } = await fixture();
  await call(db, "sync", {
    space,
    save: [task(1, { doingAt: NOW + 2, updatedAt: NOW + 2 })],
  });
  await as(db, friend);
  const taken = await call(db, "sync", {
    space,
    save: [
      task(1, {
        doingAt: NOW + 2,
        takenAt: NOW + 3,
        updatedAt: NOW + 3,
        owner: owner,
      }),
    ],
  });
  assert.deepEqual(
    [taken.tasks[0].owner, taken.tasks[0].takenAt, taken.tasks[0].doingAt],
    [friend, NOW + 3, NOW + 2],
  );
  // The owner renames it from a device that hasn't seen the take: still the friend's.
  await as(db, owner);
  const renamed = await call(db, "sync", {
    space,
    save: [
      task(1, { title: "Renamed", doingAt: NOW + 2, updatedAt: NOW + 4 }),
    ],
  });
  assert.deepEqual(
    [renamed.tasks[0].title, renamed.tasks[0].owner],
    ["Renamed", friend],
  );
  // Taking it back is a newer take.
  const back = await call(db, "sync", {
    space,
    save: [
      task(1, {
        title: "Renamed",
        doingAt: NOW + 2,
        takenAt: NOW + 5,
        updatedAt: NOW + 5,
      }),
    ],
  });
  assert.equal(back.tasks[0].owner, owner);
  await assert.rejects(
    call(db, "sync", { space, save: [task(2, { takenAt: "now" })] }),
    (error) => error.code === "PT400",
  );
});

test("a website without stages keeps a task's stage", async () => {
  const { db, space } = await fixture();
  await call(db, "sync", {
    space,
    save: [task(1, { doingAt: NOW + 2, updatedAt: NOW + 2 })],
  });
  const after = await call(db, "sync", {
    space,
    save: [task(1, { title: "Renamed", updatedAt: NOW + 3 })],
  });
  assert.deepEqual(
    [after.tasks[0].title, after.tasks[0].doingAt],
    ["Renamed", NOW + 2],
  );
});

test("a shared space's sync lists its people with their names; Personal lists none", async () => {
  const { db, space } = await fixture();
  const shared = await call(db, "sync", { space });
  assert.deepEqual(shared.people, [
    { id: owner, name: "Alice Rossi", you: true },
    { id: friend, name: "bob", you: false },
  ]);
  assert.deepEqual((await call(db, "sync", {})).people, []);
});

test("Personal tasks from before stages are their owner's", async () => {
  const db = await backendDb({ until: "20261205000100_agent_keys.sql" });
  await db.query(
    "insert into auth.users(id, email) values ($1, 'owner@example.test')",
    [owner],
  );
  await as(db, owner);
  await call(db, "sync", { save: [task(1)] });
  await db.exec(migration("20261206000100_task_stages.sql"));
  assert.equal((await call(db, "sync", {})).tasks[0].owner, owner);
});
