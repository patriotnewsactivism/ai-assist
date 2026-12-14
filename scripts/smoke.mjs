import assert from "node:assert/strict";

const site = new URL(process.argv[2] ?? "http://127.0.0.1:5000");
const get = (path) => fetch(new URL(path, site), {
  redirect: "error",
  signal: AbortSignal.timeout(10_000),
});

for (const endpoint of ["/api/healthz", "/api/readyz"]) {
  const response = await get(endpoint);
  assert.equal(response.status, 200, endpoint);
  assert.equal((await response.json()).ok, true, endpoint);
  assert.match(response.headers.get("x-request-id") ?? "", /^[a-f0-9-]{36}$/);
}

const frontend = await get("/");
assert.equal(frontend.status, 200);
assert.match(await frontend.text(), /<title>Think Tank/);
const logo = await get("/thinktank-mark.svg");
assert.equal(logo.status, 200);
assert.match(logo.headers.get("content-type") ?? "", /image\/svg\+xml/);

const config = await get("/api/config");
assert.equal(config.status, 401);
const session = await get("/api/auth/session");
assert.equal(session.status, 200);
assert.equal((await session.json()).authenticated, false);
console.log("Think Tank smoke checks passed");
