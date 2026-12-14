import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// Runtime import keeps this SSR check from pulling JSX into the server-only tsconfig.
const { default: ThinkTankInput } = await import(new URL("../../src/components/ThinkTankInput.tsx", import.meta.url).href);
import { ROLE_ORDER } from "../../src/types.js";
import type { ServerConfig } from "../../src/types.js";

const modelId = "nvidia/nemotron-3.5-super-vl:free";
const config = {
  availableProviders: ["openrouter"], tavilyEnabled: false, githubConfigured: false, ttsEnabled: false,
  freeOnly: true,
  agentMeta: Object.fromEntries(ROLE_ORDER.map(role => [role, { name: role, emoji: "", description: "test" }])),
  defaultModels: Object.fromEntries(ROLE_ORDER.map(role => [role, { provider: "openrouter", modelId }])),
} as ServerConfig;

test("free-only input visibly discloses the pinned model instead of advertising model diversity", () => {
  const html = renderToStaticMarkup(createElement(ThinkTankInput, { serverConfig: config, onStart: () => {} }));
  assert.match(html, /Free-only deployment/);
  assert.ok(html.includes(modelId));
  const normal = renderToStaticMarkup(createElement(ThinkTankInput, { serverConfig: { ...config, freeOnly: false }, onStart: () => {} }));
  assert.doesNotMatch(normal, /Free-only deployment/);
});
