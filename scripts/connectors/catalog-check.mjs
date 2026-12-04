#!/usr/bin/env node
// Checks each service in the Host's connector catalog still answers the way
// the catalog says (runtime/host/src/connectors/catalog.json). For each, one
// MCP `initialize` is POSTed with no credentials:
//
//   none   answers 200
//   key    answers 401
//   oauth  answers 401, and its sign-in server's metadata (found the way the
//          Host finds it) offers PKCE with S256 and either dynamic client
//          registration or client ID metadata documents
//
// A local entry (npm or PyPI package, run on the user's computer) has no
// address to probe. Its pin is checked against the registry instead, as the
// Host's package resolver reads it: the exact version still exists, and its
// npm `dist.integrity`, or the sha256 of its PyPI wheels, is the one pinned.
//
// Exits 1 listing the entries that changed. Needs Node 18 or later.
//
//   node scripts/connectors/catalog-check.mjs [catalog_id ...]

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CATALOG = fileURLToPath(new URL("../../runtime/host/src/connectors/catalog.json", import.meta.url));
const TIMEOUT_MS = 20_000;
const TRIES = 3;

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "zwiim-catalog-check", version: "1" },
  },
});

/** One request; a redirect is returned as it is, and the body is never read to its end (an answer may be a stream). */
async function request(url, init = {}) {
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...init, redirect: "manual", signal: abort.signal });
      if (res.status < 500) {
        const text = init.method === "POST" ? "" : await res.text();
        abort.abort();
        return { status: res.status, headers: res.headers, text };
      }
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

const initialize = (url) =>
  request(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: INITIALIZE,
  });

async function json(url) {
  const res = await request(url, { headers: { accept: "application/json" } });
  if (res.status !== 200) return null;
  try {
    const body = JSON.parse(res.text);
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

/** `/.well-known/<name>` with `path` after it, on `base`'s origin (RFC 8414 and 9728). */
const wellKnown = (base, name, path) => `${new URL(base).origin}/.well-known/${name}${path}`;
const pathOf = (url) => new URL(url).pathname.replace(/\/+$/, "");

/** The sign-in server's metadata for the MCP server at `mcpUrl`, found like the Host does. */
async function signInServer(mcpUrl, challenge) {
  const named = /resource_metadata="([^"]+)"/.exec(challenge ?? "")?.[1];
  const path = pathOf(mcpUrl);
  const candidates = [named, path && wellKnown(mcpUrl, "oauth-protected-resource", path), wellKnown(mcpUrl, "oauth-protected-resource", "")];
  let resource = null;
  for (const url of candidates.filter(Boolean)) if ((resource = await json(url))) break;
  // Without any, the service is its own sign-in server (MCP 2025-03-26).
  if (resource && !resource.authorization_servers?.length) throw new Error("the service names no sign-in server");
  const issuer = resource ? resource.authorization_servers[0] : new URL(mcpUrl).origin;
  const issuerPath = pathOf(issuer);
  const urls = [
    wellKnown(issuer, "oauth-authorization-server", issuerPath),
    wellKnown(issuer, "openid-configuration", issuerPath),
    issuerPath && `${new URL(issuer).origin}${issuerPath}/.well-known/openid-configuration`,
  ];
  for (const url of urls.filter(Boolean)) {
    const metadata = await json(url);
    if (metadata) return { issuer, metadata };
  }
  throw new Error(`no metadata for the sign-in server ${issuer}`);
}

/** The registry's own document for one pinned version, or throws. */
async function registryDocument(url) {
  const res = await request(url, { headers: { accept: "application/json" } });
  if (res.status === 404) throw new Error(`${url} has no such version`);
  if (res.status !== 200) throw new Error(`${url} answered ${res.status}`);
  return JSON.parse(res.text);
}

/** Checks a local entry's package pin the way the Host resolves it. */
async function checkPackage({ type, name, version, integrity, sha256 }) {
  if (type === "npm") {
    const doc = await registryDocument(`https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`);
    if (doc.name !== name || doc.version !== version) throw new Error("the registry answered another package");
    if (doc.dist?.integrity !== integrity) throw new Error(`integrity is now ${doc.dist?.integrity ?? "missing"}`);
    return `npm ${name}@${version}`;
  }
  if (type === "pypi") {
    const doc = await registryDocument(`https://pypi.org/pypi/${name}/${version}/json`);
    const wheels = (doc.urls ?? []).filter((file) => file.packagetype === "bdist_wheel").map((file) => file.digests?.sha256);
    if (wheels.length === 0) throw new Error("no wheel is published for this version");
    const missing = sha256.filter((digest) => !wheels.includes(digest));
    if (missing.length > 0) throw new Error(`${missing.length} pinned sha256 digests aren't among its wheels`);
    return `PyPI ${name}==${version}`;
  }
  throw new Error(`unknown package type ${type}`);
}

/** What was found, or throws saying what changed. */
async function check({ id, url, auth, local }) {
  if (local) return checkPackage(local.package);
  const res = await initialize(url);
  const want = auth.kind === "none" ? 200 : 401;
  if (res.status !== want) {
    const moved = res.headers.get("location");
    throw new Error(`expected ${want} for ${auth.kind}, got ${res.status}${moved ? ` (to ${moved})` : ""}`);
  }
  if (auth.kind !== "oauth") return auth.kind === "none" ? "open" : "key";
  const { metadata } = await signInServer(url, res.headers.get("www-authenticate"));
  if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new Error("the sign-in server doesn't offer S256");
  const registers = [metadata.registration_endpoint && "DCR", metadata.client_id_metadata_document_supported === true && "CIMD"].filter(Boolean);
  if (registers.length === 0) throw new Error("the sign-in server takes neither DCR nor CIMD");
  return `sign-in (${registers.join(" + ")})`;
}

const wanted = process.argv.slice(2);
const entries = JSON.parse(readFileSync(CATALOG, "utf8")).entries.filter((e) => wanted.length === 0 || wanted.includes(e.id));
if (entries.length === 0) {
  console.error("No such catalog entry.");
  process.exit(2);
}

const changed = [];
for (const entry of entries) {
  try {
    console.log(`ok    ${entry.id.padEnd(16)} ${await check(entry)}`);
  } catch (e) {
    changed.push(`${entry.id}: ${e.message}`);
    console.log(`FAIL  ${entry.id.padEnd(16)} ${e.message}`);
  }
}
if (changed.length > 0) {
  const lines = changed.map((c) => `  ${c}`).join("\n");
  console.error(`\n${changed.length} of ${entries.length} catalog entries changed:\n${lines}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Connector catalog::${changed.length} entries changed: ${changed.map((c) => c.split(":")[0]).join(", ")}`);
  process.exit(1);
}
console.log(`\nAll ${entries.length} catalog entries answer as listed.`);
