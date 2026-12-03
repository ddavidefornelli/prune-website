import assert from "node:assert/strict";
import { test } from "node:test";
import { as, backendDb } from "./helpers/backend-db.mjs";

const owner = "11111111-1111-4111-8111-111111111111";
const friend = "22222222-2222-4222-8222-222222222222";
const stranger = "33333333-3333-4333-8333-333333333333";
const MB = 1024 * 1024;

const list = async (db, action, args = {}) =>
  (await db.query("select public.planner_list($1, $2::jsonb, 'UTC') as result", [action, JSON.stringify(args)])).rows[0].result;
const files = async (db, action, args = {}) =>
  (await db.query("select public.planner_files($1, $2::jsonb) as result", [action, JSON.stringify(args)])).rows[0].result;
const code = (expected) => (error) => error.code === expected;

/** What Storage does on upload: an insert into storage.objects, under the caller's RLS. */
async function upload(db, path, size) {
  await db.exec("set role authenticated");
  try {
    await db.query("insert into storage.objects (bucket_id, name, metadata) values ('space-files', $1, $2::jsonb)", [
      path,
      JSON.stringify({ size }),
    ]);
  } finally {
    await db.exec("reset role");
  }
}

async function readable(db, path) {
  await db.exec("set role authenticated");
  try {
    return (await db.query("select count(*)::int as n from storage.objects where name = $1", [path])).rows[0].n === 1;
  } finally {
    await db.exec("reset role");
  }
}

async function fixture() {
  const db = await backendDb();
  await db.query(
    "insert into auth.users(id, email) values ($1, 'owner@example.test'), ($2, 'friend@example.test'), ($3, 'stranger@example.test')",
    [owner, friend, stranger],
  );
  return db;
}

/** A group space the owner made and the friend joined. */
async function group(db) {
  await as(db, owner);
  const { space, token } = await list(db, "create", { name: "Trip" });
  await as(db, friend);
  await list(db, "join", { token });
  return space;
}

const names = (result) => [...result.folders.map((f) => `${f.name}/`), ...result.files.map((f) => f.name)];

test("folders nest; files are listed once uploaded, for everyone in the space", async () => {
  const db = await fixture();
  const space = await group(db);
  await as(db, owner);
  const { id: docs } = await files(db, "folder", { space, name: " Docs " });
  const { id: plans } = await files(db, "folder", { space, parent: docs, name: "Plans" });
  const attached = await files(db, "attach", { space, folder: plans, name: "map.pdf", size: 1000, type: "application/pdf" });
  assert.equal(attached.path, `${space}/${attached.id}`);
  // Not listed until the upload finishes.
  assert.deepEqual(names(await files(db, "list", { space })), ["Docs/", "Plans/"]);
  await upload(db, attached.path, 1200);
  await as(db, friend);
  const seen = await files(db, "list", { space });
  assert.deepEqual(names(seen), ["Docs/", "Plans/", "map.pdf"]);
  assert.equal(seen.folders.find((f) => f.name === "Plans").parent, docs);
  assert.deepEqual(
    { folder: seen.files[0].folder, size: Number(seen.files[0].size), mine: seen.files[0].mine },
    { folder: plans, size: 1200, mine: false },
  );
  assert.equal(await readable(db, attached.path), true);
});

test("strangers and other spaces are refused, in the RPC and in Storage", async () => {
  const db = await fixture();
  const space = await group(db);
  await as(db, owner);
  const attached = await files(db, "attach", { space, name: "a.txt", size: 3 });
  await upload(db, attached.path, 3);
  await as(db, stranger);
  await assert.rejects(files(db, "list", { space }), code("PT404"));
  await assert.rejects(files(db, "attach", { space, name: "x", size: 1 }), code("PT404"));
  assert.equal(await readable(db, attached.path), false);
  // No upload without a record, nor into someone else's record.
  await assert.rejects(upload(db, `${space}/${crypto.randomUUID()}`, 1));
  await as(db, friend);
  const theirs = await files(db, "attach", { space, name: "b.txt", size: 3 });
  await as(db, owner);
  await assert.rejects(upload(db, theirs.path, 3));
  // A folder from another space cannot hold this space's files.
  await as(db, stranger);
  const { id: elsewhere } = await files(db, "folder", { name: "Mine" });
  await as(db, owner);
  await assert.rejects(files(db, "attach", { space, folder: elsewhere, name: "c", size: 1 }), code("PT404"));
  await assert.rejects(files(db, "list", { space: "nope" }), code("PT400"));
});

test("guests have files in Personal", async () => {
  const db = await fixture();
  await as(db, stranger, { is_anonymous: true });
  const attached = await files(db, "attach", { name: "notes.txt", size: 10 });
  assert.equal(attached.path, `${stranger}/${attached.id}`);
  await upload(db, attached.path, 10);
  assert.deepEqual(names(await files(db, "list")), ["notes.txt"]);
});

test("rename, move and delete; folders never go inside themselves", async () => {
  const db = await fixture();
  await as(db, owner);
  const { id: a } = await files(db, "folder", { name: "A" });
  const { id: b } = await files(db, "folder", { parent: a, name: "B" });
  const file = await files(db, "attach", { folder: b, name: "x.txt", size: 1 });
  await upload(db, file.path, 1);
  await files(db, "rename", { kind: "file", id: file.id, name: "y/../z.txt" });
  await files(db, "move", { kind: "file", id: file.id, folder: null });
  let now = await files(db, "list");
  assert.deepEqual([now.files[0].name, now.files[0].folder], ["y..z.txt", null]);
  await assert.rejects(files(db, "move", { kind: "folder", id: a, folder: b }), code("PT409"));
  await assert.rejects(files(db, "move", { kind: "folder", id: a, folder: a }), code("PT409"));
  await files(db, "move", { kind: "file", id: file.id, folder: b });
  // Deleting A takes B and the file; its object goes to the trash for the sweep.
  await files(db, "delete", { kind: "folder", id: a });
  now = await files(db, "list");
  assert.deepEqual(names(now), []);
  assert.deepEqual((await db.query("select public.planner_claim_file_trash(10) as path")).rows.map((r) => r.path), [file.path]);
  await db.query("select public.planner_file_trash_done($1)", [[file.path]]);
  assert.equal((await db.query("select count(*)::int as n from public.planner_file_trash")).rows[0].n, 0);
  await assert.rejects(files(db, "delete", { kind: "folder", id: a }), code("PT404"));
  await assert.rejects(files(db, "rename", { kind: "file", id: file.id, name: "  " }), code("PT400"));
});

test("limits: 25 MB a file, 250 MB a space, eight folders deep", async () => {
  const db = await fixture();
  await as(db, owner);
  await assert.rejects(files(db, "attach", { name: "big", size: 26 * MB }), code("PT409"));
  for (let n = 0; n < 10; n += 1) await files(db, "attach", { name: `f${n}`, size: 25 * MB });
  await assert.rejects(files(db, "attach", { name: "one more", size: 1 }), code("PT409"));
  let parent = null;
  for (let n = 0; n < 8; n += 1) parent = (await files(db, "folder", { parent, name: `d${n}` })).id;
  await assert.rejects(files(db, "folder", { parent, name: "too deep" }), code("PT409"));
});

test("deleting a space or erasing an account trashes its files", async () => {
  const db = await fixture();
  const space = await group(db);
  await as(db, friend);
  const shared = await files(db, "attach", { space, name: "s.txt", size: 1 });
  const own = await files(db, "attach", { name: "p.txt", size: 1 });
  await as(db, owner);
  await list(db, "leave", { space });
  await as(db, friend);
  await list(db, "erase");
  const trashed = (await db.query("select path from public.planner_file_trash order by path")).rows.map((r) => r.path);
  assert.deepEqual(trashed, [shared.path, own.path].sort());
});

test("only the service role sweeps", async () => {
  const db = await fixture();
  await db.exec("set role authenticated");
  try {
    await assert.rejects(db.query("select public.planner_claim_file_trash(10)"));
    await assert.rejects(db.query("select * from public.planner_file_trash"));
  } finally {
    await db.exec("reset role");
  }
});
