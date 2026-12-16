import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// Runtime import keeps this SSR check from pulling JSX into the server-only tsconfig.
const { default: ThinkTankInput } = await import(new URL("../../src/components/ThinkTankInput.tsx", import.meta.url).href);
import { ROLE_ORDER } from "../../src/types.js";
import type { ServerConfig } from "../../src/types.js";

const config = {
  availableProviders: ["openrouter", "kilo"], tavilyEnabled: false, githubConfigured: false, ttsEnabled: false,
  freeOnly: true,
  agentMeta: Object.fromEntries(ROLE_ORDER.map(role => [role, { name: role, emoji: "", description: "test" }])),
  defaultModels: {
    researcher: { provider: "openrouter", modelId: "nvidia/nemotron-3.5-lightning:free" },
    steelman: { provider: "openrouter", modelId: "nvidia/nemotron-3.5-super-vl:free" },
    adversary: { provider: "openrouter", modelId: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free" },
    expert: { provider: "openrouter", modelId: "recursive/flint-v1.1:free" },
    synthesizer: { provider: "kilo", modelId: "meta/muse-ember-1.1:free" },
    judge: { provider: "kilo", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free" },
  },
} as ServerConfig;

test("free-only input discloses the diverse free hierarchy with unlocked model selection", () => {
  const html = renderToStaticMarkup(createElement(ThinkTankInput, { serverConfig: config, onStart: () => {} }));
  assert.match(html, /Free-only deployment/);
  assert.match(html, /different model per agent/);
  assert.doesNotMatch(html, /Model selection is locked/);
  const normal = renderToStaticMarkup(createElement(ThinkTankInput, { serverConfig: { ...config, freeOnly: false }, onStart: () => {} }));
  assert.doesNotMatch(normal, /Free-only deployment/);
});
