import assert from "node:assert/strict";
import { test } from "node:test";

const FREE_MODEL = "nvidia/nemotron-3.5-super-vl:free";
const requests: Array<{ url: string; body: any }> = [];
let responseStatus = 200;
process.env.THINKTANK_FREE_ONLY = "true";
for (const key of ["OPENROUTER_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY", "COHERE_API_KEY"]) {
  process.env[key] = "test-only-not-a-real-key";
}
// Install before dynamic import: even module-startup traffic is captured, never sent.
globalThis.fetch = async (url, init) => {
  requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
  return new Response(JSON.stringify({ choices: [{ message: { content: "test answer" } }] }), {
    status: responseStatus, headers: { "content-type": "application/json" },
  });
};
const { callModel, getAvailableProviders } = await import("../../engine/providers.js");

test("free-only import makes no automatic credential or inference requests", async () => {
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, []);
});

test("free-only pins every OpenRouter model including aliases and rejects all other providers before network", async () => {
  requests.length = 0;
  for (const model of [FREE_MODEL, "gpt-4o", "openrouter/free", "thinkingmachines/inkling-small:free"]) {
    assert.equal((await callModel("openrouter", model, [{ role: "user", content: "test" }])).content, "test answer");
  }
  assert.equal(requests.length, 4);
  assert.ok(requests.every(request => request.url === "https://openrouter.ai/api/v1/chat/completions" && request.body.model === FREE_MODEL));
  requests.length = 0;
  for (const provider of ["openai", "deepseek", "groq", "gemini", "cohere"] as const) {
    await assert.rejects(callModel(provider, "anything", [], { retries: 0 }), /THINKTANK_FREE_ONLY/);
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(getAvailableProviders(), ["openrouter"]);
});

test("free-only agents override custom selections and emit the model actually called", async () => {
  process.env.TAVILY_API_KEY = "";
  const { runRoundtable, DEFAULT_AGENT_MODELS } = await import("../../engine/roundtable.js");
  const events: import("../../engine/types.js").SSEEventPayload[] = [];
  const custom = Object.fromEntries(Object.keys(DEFAULT_AGENT_MODELS).map(role => [role, { provider: "openai", modelId: "gpt-4o" }])) as typeof DEFAULT_AGENT_MODELS;
  requests.length = 0;
  await runRoundtable({ input: "test", maxRounds: 1, agentModels: custom }, {
    mode: "RESEARCH_MODE", confidence_score: 100, extracted_goal: "test", suggested_domain: "test", reasoning: "test",
  }, event => events.push(event));
  const completed = events.filter(event => event.type === "agent_complete");
  assert.equal(completed.length, 6);
  for (const event of completed) {
    assert.equal(event.data.provider, "openrouter");
    assert.equal(event.data.modelId, FREE_MODEL);
  }
  assert.equal(requests.length, 6);
  assert.ok(requests.every(request => request.body.model === FREE_MODEL));
});

test("unset free-only preserves provider choices and legacy model aliases", async () => {
  delete process.env.THINKTANK_FREE_ONLY;
  try {
    requests.length = 0;
    await callModel("openai", "gpt-4o", [{ role: "user", content: "test" }]);
    await callModel("openrouter", "thinkingmachines/inkling-small:free", [{ role: "user", content: "test" }]);
    assert.equal(requests[0]?.url, "https://api.openai.com/v1/chat/completions");
    assert.equal(requests[0]?.body.model, "gpt-4o");
    assert.equal(requests[1]?.body.model, "openrouter/free");
    assert.deepEqual(getAvailableProviders(), ["gemini", "deepseek", "groq", "openai", "openrouter", "cohere"]);
  } finally { process.env.THINKTANK_FREE_ONLY = "true"; }
});

test("free-only router and agent failure cannot expand the fallback chain", async () => {
  const { routeInput } = await import("../../engine/router.js");
  const { runRoundtable, DEFAULT_AGENT_MODELS } = await import("../../engine/roundtable.js");
  responseStatus = 503;
  try {
    requests.length = 0;
    assert.equal((await routeInput("write code")).mode, "CODE_MODE");
    assert.equal(requests.length, 1, "router must not retry alternate model candidates");
    requests.length = 0;
    await assert.rejects(runRoundtable({ input: "test", maxRounds: 1, agentModels: DEFAULT_AGENT_MODELS }, {
      mode: "RESEARCH_MODE", confidence_score: 100, extracted_goal: "test", suggested_domain: "test", reasoning: "test",
    }, () => {}));
    assert.equal(requests.length, 1, "agent must fail rather than try alternate models");
    assert.ok(requests.every(request => request.body.model === FREE_MODEL));
  } finally { responseStatus = 200; }
});

