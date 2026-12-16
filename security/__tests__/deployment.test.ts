import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { test } from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const apiKey = "test-only-api-key-".repeat(2);

// Isolated cwd + explicit env prevent dotenv or SDKs from reading real credentials.
async function startServer(auth: Record<string, string | undefined>, dotenv = "") {
  const cwd = await mkdtemp(`${root}.deployment-test-`);
  const bootstrap = `${cwd}/bootstrap.mjs`;
  if (dotenv) await writeFile(`${cwd}/.env`, dotenv);
  await writeFile(bootstrap, `
    import express from 'express';
    globalThis.fetch = async () => { console.log('TEST_NETWORK'); throw new Error('Network forbidden in startup test'); };
    const listen = express.application.listen;
    express.application.listen = function () {
      const server = listen.call(this, 0, '127.0.0.1', () => {
        console.log('TEST_PORT=' + server.address().port);
      });
      return server;
    };
    await import(${JSON.stringify(new URL("../../server.ts", import.meta.url).href)});
  `);
  const child = spawn(process.execPath, ["--import", "tsx", bootstrap], {
    cwd,
    env: { PATH: process.env.PATH!, NODE_ENV: "production", OPENROUTER_API_KEY: "test-only-openrouter", THINKTANK_FREE_ONLY: "true", ...auth },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", chunk => { output += String(chunk); });
  child.stderr.on("data", chunk => { output += String(chunk); });
  const ready = new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timed out: ${output}`)), 10_000);
    child.stdout.on("data", () => {
      const port = output.match(/TEST_PORT=(\d+)/)?.[1];
      if (port) { clearTimeout(timer); resolve(Number(port)); }
    });
    child.once("exit", () => { clearTimeout(timer); resolve(null); });
    child.once("error", reject);
  });
  return { child, ready, output: () => output, cleanup: async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); }
    await rm(cwd, { recursive: true, force: true });
  } };
}

test("OpenRouter-only production server starts and keeps API authentication", async () => {
  const server = await startServer({ THINKTANK_API_KEYS: apiKey });
  try {
    const port = await server.ready;
    assert.ok(port, server.output());
    const url = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${url}/api/healthz`)).status, 200);
    assert.equal((await fetch(`${url}/api/config`)).status, 401);
    const config = await fetch(`${url}/api/config`, { headers: { authorization: `Bearer ${apiKey}` } });
    assert.equal(config.status, 200);
    const body = await config.json();
    assert.deepEqual(body.availableProviders, ["openrouter"]);
    assert.equal(body.freeOnly, true);
    assert.equal(Object.keys(body.defaultModels).length, 6);
    // Diverse free hierarchy: Judge/Synthesizer via Kilo, other agents on distinct OpenRouter free models.
    assert.deepEqual(body.defaultModels.judge, { provider: "kilo", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free" });
    assert.deepEqual(body.defaultModels.synthesizer, { provider: "kilo", modelId: "meta/muse-ember-1.1:free" });
    for (const role of ["researcher", "steelman", "adversary", "expert"]) {
      assert.equal(body.defaultModels[role].provider, "openrouter");
      assert.ok(body.defaultModels[role].modelId.endsWith(":free"));
    }
    const modelIds = Object.values(body.defaultModels).map((model: any) => model.modelId);
    assert.equal(new Set(modelIds).size, 6, "each agent runs a different free model");
  } finally { await server.cleanup(); }
});

test("free-only loaded from dotenv suppresses probes before provider modules initialize", async () => {
  const server = await startServer({ THINKTANK_API_KEYS: apiKey, THINKTANK_FREE_ONLY: undefined }, "THINKTANK_FREE_ONLY=true\n");
  try {
    assert.ok(await server.ready, server.output());
    assert.doesNotMatch(server.output(), /TEST_NETWORK/);
  } finally { await server.cleanup(); }
});

test("free-only refuses metered speech inference even if a Deepgram key is configured", async () => {
  const server = await startServer({ THINKTANK_API_KEYS: apiKey, DEEPGRAM_API_KEY: "test-only-deepgram" });
  try {
    const port = await server.ready;
    assert.ok(port, server.output());
    const headers = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
    const config = await (await fetch(`http://127.0.0.1:${port}/api/config`, { headers })).json();
    assert.equal(config.ttsEnabled, false);
    const speech = await fetch(`http://127.0.0.1:${port}/api/tts`, { method: "POST", headers, body: JSON.stringify({ text: "test" }) });
    assert.equal(speech.status, 403);
    assert.match((await speech.json()).error, /THINKTANK_FREE_ONLY/);
  } finally { await server.cleanup(); }
});

test("OpenRouter-only production startup still fails closed without auth or with auth disabled", async () => {
  for (const auth of [{}, { THINKTANK_AUTH: "disabled" }]) {
    const server = await startServer(auth);
    try {
      assert.equal(await server.ready, null);
      assert.equal(server.child.exitCode, 1);
      assert.match(server.output(), /refusing to start|not allowed/);
    } finally { await server.cleanup(); }
  }
});
