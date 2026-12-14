import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCouncil } from "../engine/council.js";
import { FREE_COUNCIL_MODELS } from "../engine/modelPolicy.js";
import { DEFAULT_AGENT_MODELS, runRoundtable } from "../engine/roundtable.js";
import type { RouterOutput, SSEEventPayload, ThinkTankConfig } from "../engine/types.js";

const config: ThinkTankConfig = {
  input: "Compare maintenance costs and service reliability.",
  council: "adaptive",
  maxRounds: 1,
  agentModels: DEFAULT_AGENT_MODELS,
};
const routing: RouterOutput = {
  mode: "RESEARCH_MODE",
  extracted_goal: config.input,
  suggested_domain: "Operations",
  confidence_score: 95,
  reasoning: "A cost and reliability decision",
  specialties: ["economics", "reliability", "operations"],
};

test("councils change with the task and always contain three unique specialists", () => {
  const first = buildCouncil(config, { ...routing, specialties: ["economics", "economics", "__proto__", "reliability"] });
  const second = buildCouncil(
    { ...config, input: "Analyze a dataset for sampling bias", enableSteelman: false },
    { ...routing, mode: "DATA_MODE", suggested_domain: "Statistics", specialties: [] },
  );
  assert.equal(first.length, 8);
  assert.equal(second.length, 7);
  assert.equal(new Set(first.map(member => member.id)).size, first.length);
  assert.deepEqual(first.filter(member => member.role === "expert").map(member => member.id), ["economics", "reliability", "operations"]);
  assert.ok(second.some(member => member.id === "statistics"));
  assert.ok(!second.some(member => member.id === "economics" || member.id === "steelman"));
});

test("specialists debate earlier claims and a free fallback stays on the council allowlist", async (t) => {
  const env = { ...process.env };
  process.env.THINKTANK_FREE_ONLY = "true";
  process.env.OPENROUTER_API_KEY = "test-only";
  process.env.TAVILY_API_KEY = "";
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const key of ["THINKTANK_FREE_ONLY", "OPENROUTER_API_KEY", "TAVILY_API_KEY"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  const attempts: Array<{ model: string; system: string; input: string }> = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
    const body = JSON.parse(String(options?.body));
    const system = body.messages[0].content as string;
    const input = body.messages[1].content as string;
    attempts.push({ model: body.model, system, input });
    if (system.includes("Reliability Engineer") && body.model === FREE_COUNCIL_MODELS[0]) {
      return Response.json({}, { status: 503 });
    }
    const content = input.includes("Output ONLY the JSON verdict")
      ? JSON.stringify({ approved: true, score: 90, consensusPoints: ["Maintenance time matters"], contestedPoints: ["How to value downtime"] })
      : system.includes("Economist") ? "Maintenance time matters." : "Consider how to value downtime.";
    return Response.json({ choices: [{ message: { content } }] });
  };
  const events: SSEEventPayload[] = [];
  await runRoundtable(config, routing, event => events.push(event));
  const roster = events.find(event => event.type === "council");
  const turns = events.filter(event => event.type === "agent_complete");
  assert.equal(roster?.data.members.length, 8);
  assert.deepEqual(turns.map(event => event.data.memberId), roster?.data.members.map(member => member.id));
  assert.equal(new Set(turns.map(event => event.data.modelId)).size, 3);
  assert.ok(attempts.every(call => FREE_COUNCIL_MODELS.some(model => model === call.model)));
  assert.equal(attempts.filter(call => call.system.includes("Reliability Engineer")).length, 2);
  assert.ok(attempts.some(call => call.system.includes("Reliability Engineer") && call.input.includes("Economist:\nMaintenance time matters.")));
  assert.ok(attempts.some(call => call.system.includes("The Challenger") && call.input.includes("Reliability Engineer:")));
  const round = events.find(event => event.type === "round_complete");
  assert.deepEqual(round?.data.memory.contestedPoints, ["How to value downtime"]);
});
