#!/usr/bin/env node
// Run `cargo test` on a system that is still being ported, and hold it to a
// written list of what does not work there yet:
//
//   node scripts/ci/cargo-tests.mjs <list> <cargo test arguments...>
//
// `<list>` names scripts/ci/known-failures/<list>.txt. Each line there is
//
//   <test name>  # <reason>          fails today, and is run anyway
//   hangs: <test name>  # <reason>   never ends, so it is left out of the run
//
// A failure that is not listed fails the run. A listed test that passes does
// too: take it off the list, so the list only gets shorter.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** `{ fails, hangs }`: test names of a list. Throws on a line with no reason. */
export function parseList(text) {
  const list = { fails: new Set(), hangs: new Set() };
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = line.match(/^(hangs: )?(\S+)\s+# \S/);
    if (!match) throw new Error(`no test name and reason in: ${line}`);
    (match[1] ? list.hangs : list.fails).add(match[2]);
  }
  return list;
}

/** What one output line of the test harness says: `{ name, ok }`, or null. */
export function parseLine(line) {
  const match = line.match(/^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED)\b/);
  return match && { name: match[1], ok: match[2] === "ok" };
}

/** Problems of a run, as lines to print; none when it matches the list. */
export function judge({ passed, failed, finished, exitCode }, list) {
  const problems = [...failed].filter((name) => !list.fails.has(name)).map((name) => `fails and is not listed: ${name}`);
  problems.push(...[...list.fails].filter((name) => passed.has(name)).map((name) => `passes now, take it off the list: ${name}`));
  // No failed test, yet cargo failed: it did not compile, or the tests crashed.
  if (exitCode !== 0 && (!finished || failed.size === 0)) problems.push(`cargo test ended early with code ${exitCode}`);
  return problems;
}

async function main([name, ...args]) {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "known-failures", `${name}.txt`);
  const list = parseList(fs.readFileSync(file, "utf8"));
  const skips = [...list.hangs].flatMap((test) => ["--skip", test]);
  const cargo = spawn("cargo", ["test", "--no-fail-fast", ...args, "--", ...skips], { stdio: ["ignore", "pipe", "inherit"] });
  const run = { passed: new Set(), failed: new Set(), finished: false, exitCode: null };
  let rest = "";
  cargo.stdout.setEncoding("utf8").on("data", (chunk) => {
    process.stdout.write(chunk);
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      const result = parseLine(line);
      if (result) (result.ok ? run.passed : run.failed).add(result.name);
      if (line.startsWith("test result:")) run.finished = true;
    }
  });
  run.exitCode = await new Promise((resolve, reject) => cargo.on("error", reject).on("close", resolve));
  const problems = judge(run, list);
  console.log(`\n${run.passed.size} passed, ${run.failed.size} failed (${list.fails.size} listed), ${list.hangs.size} left out`);
  for (const problem of problems) console.log(problem);
  process.exitCode = problems.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
