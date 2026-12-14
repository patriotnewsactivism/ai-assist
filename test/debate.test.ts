import assert from "node:assert/strict";
import { APIConnectionTimeoutError } from "openai";
import { test } from "node:test";

const calls: Array<{ url: string; model: string; prompt: string }> = [];
process.env.OPENAI_API_KEY = "test";
process.env.OPENROUTER_API_KEY = "";
process.env.TAVILY_API_KEY = "test";
const source = { title: "Tree Cover Study", url: "https://example.org/study", content: "The shaded trail was four degrees cooler." };

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url === "https://api.tavily.com/search") return Response.json({ results: [source] });
  const body = JSON.parse(String(options?.body));
  calls.push({ url, model: body.model, prompt: body.messages.at(-1)?.content ?? "" });
  if (url.startsWith("https://api.openai.com/") && body.model === "gpt-4o") {
    throw new DOMException("Simulated provider timeout", "AbortError");
  }
  assert.match(url, /^https:\/\/api\.openai\.com\//);
  return Response.json({ choices: [{ message: { content: "Shade reduces heat [1]. https://example.org/study" } }] });
};
const { runRoundtable, DEFAULT_AGENT_MODELS } = await import("../engine/roundtable.js");
const { callModel } = await import("../engine/providers.js");

test("a provider timeout triggers a configured fallback and researcher attribution survives the round", async () => {
  try {
    delete process.env.THINKTANK_FREE_ONLY;
    await assert.rejects(callModel("openai", "gpt-4o", []), APIConnectionTimeoutError);
    calls.length = 0;
    const models = Object.fromEntries(Object.keys(DEFAULT_AGENT_MODELS).map(role => [role, {
      provider: "openai", modelId: role === "researcher" ? "gpt-4o" : "gpt-4o-mini",
    }])) as typeof DEFAULT_AGENT_MODELS;
    const events: import("../engine/types.js").SSEEventPayload[] = [];
    const input = "Explain the effect of shade on a trail.";
    const answer = await runRoundtable({ input, maxRounds: 1, agentModels: models, enableSteelman: false }, {
      mode: "RESEARCH_MODE", confidence_score: 100, extracted_goal: input,
      suggested_domain: "urban forestry", reasoning: "Research question",
    }, event => events.push(event));
    assert.deepEqual(calls.slice(0, 2).map(call => call.model), ["gpt-4o", "gpt-4o-mini"]);
    assert.ok(calls[1]?.prompt.includes(source.url) && calls[1]?.prompt.includes(source.content));
    const researcher = events.find(event => event.type === "agent_complete" && event.data.role === "researcher");
    assert.ok(researcher?.type === "agent_complete");
    assert.equal(researcher.data.provider, "openai");
    assert.equal(researcher.data.modelId, "gpt-4o-mini");
    assert.deepEqual(researcher.data.searchResults?.[0], source);
    assert.ok(answer.includes(source.url));
    assert.equal(events.at(-1)?.type, "complete");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
