import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { judge, parseLine, parseList } from "./cargo-tests.mjs";

const run = (over) => ({ passed: new Set(), failed: new Set(), finished: true, exitCode: 0, ...over });

test("a list names tests with reasons", () => {
  const list = parseList("# Windows\n\na::b  # needs a shell\nhangs: c::d  # waits for a pipe\n");
  assert.deepEqual([[...list.fails], [...list.hangs]], [["a::b"], ["c::d"]]);
  assert.throws(() => parseList("a::b\n"), /no test name and reason/);
});

test("result lines are read, other lines are not", () => {
  assert.deepEqual(parseLine("test a::b ... ok"), { name: "a::b", ok: true });
  assert.deepEqual(parseLine("test a::b - should panic ... FAILED"), { name: "a::b", ok: false });
  assert.equal(parseLine("test a::b ... ignored"), null);
  assert.equal(parseLine("test result: ok. 3 passed"), null);
});

test("only a run that matches the list is fine", () => {
  const list = parseList("a::b  # not ported\n");
  const failed = new Set(["a::b"]);
  assert.deepEqual(judge(run({ failed, exitCode: 101 }), list), []);
  assert.equal(judge(run({ failed: new Set(["a::b", "x"]), exitCode: 101 }), list).length, 1);
  assert.match(judge(run({ passed: new Set(["a::b"]) }), list)[0], /take it off/);
  assert.match(judge(run({ finished: false, exitCode: 101 }), list)[0], /ended early/);
});

test("the lists in the repository are well formed", () => {
  const dir = new URL("known-failures/", import.meta.url);
  for (const file of fs.readdirSync(dir)) parseList(fs.readFileSync(new URL(file, dir), "utf8"));
});
