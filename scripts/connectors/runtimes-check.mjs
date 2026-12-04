#!/usr/bin/env node
// Checks the private Node and uv pins in the Host (runtime/host/src/connectors/
// local/runtimes.json) against what their publishers say. For each runtime and
// macOS arch:
//
//   node   the sha256 listed for the archive in that release's SHASUMS256.txt
//   uv     the sha256 in the release's `<archive>.sha256` file
//
// and the archive's URL must be the one the publisher uses for that version
// and still answer. A wrong pin fails here, not on a user's Mac. Exits 1
// listing what is wrong. Needs Node 18 or later.
//
//   node scripts/connectors/runtimes-check.mjs

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PINS = fileURLToPath(new URL("../../runtime/host/src/connectors/local/runtimes.json", import.meta.url));
const TIMEOUT_MS = 30_000;
const TRIES = 3;

/** Where each publisher keeps an archive, and its checksum. */
const publishers = {
  node: {
    archive: (version, platform) => `node-v${version}-${platform}.tar.gz`,
    url: (version, platform) => `https://nodejs.org/dist/v${version}/node-v${version}-${platform}.tar.gz`,
    async published(version, archive) {
      const sums = await text(`https://nodejs.org/dist/v${version}/SHASUMS256.txt`);
      const line = sums.split("\n").find((l) => l.trim().endsWith(` ${archive}`));
      if (!line) throw new Error(`SHASUMS256.txt for v${version} doesn't list ${archive}`);
      return line.trim().split(/\s+/)[0];
    },
  },
  uv: {
    archive: (_version, platform) => `uv-${{ "darwin-arm64": "aarch64", "darwin-x64": "x86_64" }[platform]}-apple-darwin.tar.gz`,
    url: (version, platform) =>
      `https://github.com/astral-sh/uv/releases/download/${version}/${publishers.uv.archive(version, platform)}`,
    async published(version, archive) {
      const sum = await text(`https://github.com/astral-sh/uv/releases/download/${version}/${archive}.sha256`);
      return sum.trim().split(/\s+/)[0];
    },
  },
};

/** One request, retried when the other side is busy or unreachable. */
async function request(url, init = {}) {
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...init, signal: abort.signal });
      if (res.status < 500) return res;
      last = `answered ${res.status}`;
      await res.body?.cancel();
    } catch (e) {
      last = e.name === "AbortError" ? "timed out" : `failed: ${e.cause?.code ?? e.message}`;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < TRIES) await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw new Error(`${url} ${last}`);
}

async function text(url) {
  const res = await request(url);
  if (res.status !== 200) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

/** The Node floor from the Host's runtimes.rs: 24.5 on the 24 line, anything from 25. */
const atLeastFloor = (v) => {
  const [major, minor] = v.split(".").map(Number);
  return major >= 25 || (major === 24 && minor >= 5);
};

/** What is wrong with one pin, or null. */
async function check(name, version, platform, pin) {
  const publisher = publishers[name];
  if (name === "node" && !atLeastFloor(version)) return `Node ${version} is older than the 24.5 floor`;
  const want = publisher.url(version, platform);
  if (pin.url !== want) return `url is ${pin.url}, expected ${want}`;
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) return "sha256 isn't 64 lowercase hex digits";
  const published = await publisher.published(version, publisher.archive(version, platform));
  if (published !== pin.sha256) return `sha256 is ${pin.sha256}, the publisher lists ${published}`;
  // Only the headers: the archive itself is tens of megabytes.
  const res = await request(pin.url, { method: "HEAD" });
  await res.body?.cancel();
  if (res.status !== 200) return `${pin.url} answered ${res.status}`;
  return null;
}

const pins = JSON.parse(readFileSync(PINS, "utf8"));
const wrong = [];
let checked = 0;
for (const name of Object.keys(publishers)) {
  const { version, ...platforms } = pins[name] ?? {};
  if (!version || Object.keys(platforms).length === 0) {
    wrong.push(`${name}: no version or no downloads`);
    continue;
  }
  for (const platform of ["darwin-arm64", "darwin-x64"]) {
    const label = `${name} ${version} ${platform}`;
    try {
      const problem = platforms[platform] ? await check(name, version, platform, platforms[platform]) : "no pin";
      if (problem) throw new Error(problem);
      console.log(`ok    ${label}`);
    } catch (e) {
      wrong.push(`${label}: ${e.message}`);
      console.log(`FAIL  ${label}  ${e.message}`);
    }
    checked++;
  }
}
if (wrong.length > 0) {
  console.error(`\n${wrong.length} of ${checked} runtime pins are wrong:\n${wrong.map((w) => `  ${w}`).join("\n")}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Connector runtimes::${wrong.length} pins are wrong`);
  process.exit(1);
}
console.log(`\nAll ${checked} runtime pins match their publishers.`);
