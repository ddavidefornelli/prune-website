import assert from "node:assert/strict";
import { test } from "node:test";
import { FileTree } from "../src/files/file-tree.ts";
import { FileSweep } from "../server/files/sweep.ts";

const space = "11111111-1111-4111-8111-111111111111";
const tree = FileTree.parse({
  space,
  folders: [
    { id: "a", parent: null, name: "A", createdAt: 1 },
    { id: "b", parent: "a", name: "B", createdAt: 2 },
    { id: "c", parent: "b", name: "C", createdAt: 3 },
    { id: "d", parent: null, name: "D", createdAt: 4 },
    { name: "no id" },
  ],
  files: [
    { id: "f1", folder: null, name: "top.txt", size: "12", type: "text/plain", createdAt: 5, mine: true },
    { id: "f2", folder: "c", name: "deep.pdf", size: 3 * 1024 * 1024, createdAt: 6 },
  ],
  used: 100,
  limit: 200,
});

test("the tree reads folders and files, and finds its way around", () => {
  assert.equal(tree.folders.length, 4);
  assert.deepEqual(tree.foldersIn(null).map((f) => f.name), ["A", "D"]);
  assert.deepEqual(tree.filesIn(null).map((f) => [f.name, f.size, f.mine]), [["top.txt", 12, true]]);
  assert.deepEqual(tree.trail("c").map((f) => f.name), ["A", "B", "C"]);
  assert.deepEqual(tree.trail(null), []);
  assert.deepEqual(tree.outline().map((row) => [row.folder.name, row.depth]), [["A", 0], ["B", 1], ["C", 2], ["D", 0]]);
  assert.deepEqual([...tree.within("a")].sort(), ["a", "b", "c"]);
  assert.equal(tree.count("a"), 3);
  assert.equal(tree.has("zzz"), false);
  assert.equal(tree.path(tree.files[1]), `${space}/f2`);
  assert.deepEqual([FileTree.size(0), FileTree.size(1536), FileTree.size(3 * 1024 * 1024), FileTree.size(12 * 1024 * 1024)], ["0 B", "1.5 KB", "3.0 MB", "12 MB"]);
  assert.equal(FileTree.parse(null).files.length, 0);
});

test("the sweep removes trashed objects in batches and keeps failed ones", async () => {
  const paths = Array.from({ length: 250 }, (_, n) => `p${n}`);
  const removed = [];
  const done = [];
  let calls = 0;
  const sweep = new FileSweep({
    claim: async (limit) => paths.slice(0, limit),
    remove: async (batch) => {
      calls += 1;
      if (calls === 2) throw new Error("storage down");
      removed.push(...batch);
    },
    done: async (batch) => void done.push(...batch),
  });
  assert.equal(await sweep.run(), 150);
  assert.equal(removed.length, 150);
  assert.deepEqual(done, removed);
  assert.ok(!done.includes("p100"));
  const broken = new FileSweep({
    claim: async () => {
      throw new Error("db down");
    },
    remove: async () => {},
    done: async () => {},
  });
  assert.equal(await broken.run(), 0);
});
