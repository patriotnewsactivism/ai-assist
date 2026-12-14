import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import PDFDocument from "pdfkit";
import { extractHtml, extractPdf, fetchUrl } from "../engine/documents.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const apiKey = "runtime-test-only-api-key-123456";
const headers = { Authorization: `Bearer ${apiKey}` };

async function startServer(storage: string) {
  const serverModule = new URL("../server.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import express from "express";
    const listen = express.application.listen;
    express.application.listen = function () {
      const server = listen.call(this, 0, "127.0.0.1");
      server.on("listening", () => console.log("PORT=" + server.address().port));
      return server;
    };
    globalThis.fetch = async (url, init) => {
      if (String(url) !== "https://openrouter.ai/api/v1/chat/completions") throw new Error("Unexpected outbound request");
      const body = JSON.parse(init.body);
      const isRouter = body.messages[1].content.startsWith("Classify this task");
      if (!isRouter) await new Promise(resolve => setTimeout(resolve, 100));
      return Response.json({ choices: [{ message: { content: isRouter
        ? JSON.stringify({ mode: "RESEARCH_MODE", extracted_goal: "Explain shade" })
        : "Shade keeps the trail cooler." } }] });
    };
    await import(${JSON.stringify(serverModule)});
  `], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      OPENROUTER_API_KEY: "test-only",
      THINKTANK_FREE_ONLY: "true",
      THINKTANK_API_KEYS: `test:${apiKey}`,
      THINKTANK_RUNS_DIR: storage,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errorOutput = "";
  const close = () => child.exitCode === null && child.signalCode === null
    ? (child.kill(), once(child, "exit"))
    : Promise.resolve();
  child.stderr.on("data", chunk => { errorOutput += chunk; });
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timed out: ${errorOutput}`)), 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(`Server exited: ${errorOutput}`));
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const port = output.match(/PORT=(\d+)/)?.[1];
      if (!port) return;
      clearTimeout(timer);
      resolve(`http://127.0.0.1:${port}`);
    });
  }).catch(async error => { await close(); throw error; });
  return { url, close, logs: () => output };
}

test("HTTP debate replays late and resumed streams and persists one complete result across restart", async () => {
  const storage = await mkdtemp(path.join(os.tmpdir(), "thinktank-runs-"));
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    server = await startServer(storage);
    const request = (pathname: string) => fetch(`${server!.url}${pathname}`, { headers });
    const health = await fetch(`${server.url}/api/healthz`);
    assert.deepEqual(await health.json(), { ok: true, checks: { runStorage: true } });
    const requestId = health.headers.get("x-request-id");
    assert.match(requestId ?? "", /^[a-f0-9-]{36}$/);
    assert.equal((await fetch(`${server.url}/api/debate/runs`)).status, 401);

    const start = await fetch(`${server.url}/api/debate`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ input: "Private debate prompt", maxRounds: 1, enableSteelman: false }),
    });
    assert.equal(start.status, 200);
    const { sessionId } = await start.json();
    const runPath = `/api/debate/runs/${sessionId}`;
    let initial;
    for (let attempt = 0; attempt < 40; attempt++) {
      initial = await (await request(runPath)).json();
      if (initial.events.some((event: { type: string }) => event.type === "agent_complete")) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(initial?.status, "running");
    assert.ok(initial.events.length > 1);
    assert.equal((await fetch(`${server.url}${runPath}`, { headers, method: "DELETE" })).status, 409);

    const stream = await request(`/api/debate/stream/${sessionId}`);
    const events = await stream.text();
    assert.equal((events.match(/"type":"routing"/g) ?? []).length, 1);
    assert.equal((events.match(/"type":"agent_complete"/g) ?? []).length, 5);
    assert.equal((events.match(/"type":"complete"/g) ?? []).length, 1);

    const finished = await (await request(runPath)).json();
    assert.equal(finished.status, "complete");
    assert.equal(finished.events.at(-1).data.totalRounds, 1);
    assert.ok(finished.finalOutput);
    const resumed = await request(`/api/debate/stream/${sessionId}?after=${finished.events.length - 1}`);
    assert.deepEqual((await resumed.text()).match(/"type":"\w+"/g), ['"type":"complete"']);
    assert.ok((await (await request(`${runPath}/export/pdf`)).text()).startsWith("%PDF"));
    const logs = server.logs();
    assert.ok(logs.includes(requestId!) && logs.includes('"event":"debate_finished"'));
    assert.doesNotMatch(logs, /Private debate prompt|runtime-test-only-api-key/);

    await server.close();
    server = await startServer(storage);
    assert.deepEqual(await (await request(runPath)).json(), finished);
    assert.equal((await (await request("/api/debate/runs")).json()).runs[0].sessionId, sessionId);

    const older = { ...finished, sessionId: "1720000000000", events: [], status: "running", finalOutput: "" };
    await writeFile(path.join(storage, `${older.sessionId}.json`), JSON.stringify(older));
    assert.match(await (await request(`/api/debate/stream/${older.sessionId}`)).text(), /Server restarted/);
  } finally {
    await server?.close();
    await rm(storage, { recursive: true, force: true });
  }
});

test("document extraction retains relevant HTML and parses a generated PDF", async () => {
  assert.equal(extractHtml("<title>Shade</title><header>Menu</header><article><p>A shaded path.</p><script>removed</script></article>"), "A shaded path.");
  const pdf = new PDFDocument();
  const chunks: Buffer[] = [];
  pdf.on("data", chunk => chunks.push(chunk));
  const ended = once(pdf, "end");
  pdf.text("A shaded path.");
  pdf.end();
  await ended;
  assert.match(await extractPdf(Buffer.concat(chunks)), /A shaded path/);
});

test("document retrieval rejects local destinations and unsuitable protocols without a connection", async () => {
  for (const address of ["http://127.0.0.1/", "http://[::1]/", "https://localhost/", "file:///document.pdf"]) {
    await assert.rejects(fetchUrl(address), /public HTTP or HTTPS|fetch failed/);
  }
});
