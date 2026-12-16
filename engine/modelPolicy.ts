import type { Provider } from "./types.js";

export const FREE_MODEL_ID = "nvidia/nemotron-3.5-super-vl:free";
export const FREE_COUNCIL_MODELS = [
  FREE_MODEL_ID,
  "meta/muse-ember-1.1:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
] as const;

export function isFreeOnly(): boolean {
  return process.env["THINKTANK_FREE_ONLY"] === "true";
}
export function isFreeOpenRouterModel(modelId: string): boolean {
  return modelId === "openrouter/free" || modelId.endsWith(":free");
}
export function isFreeKiloModel(modelId: string): boolean {
  return modelId === "kilo-auto/free" || modelId.endsWith(":free");
}
// Free-only guard (Dec 15 2026): diverse free models allowed per agent;
// anything paid or non-OpenRouter is pinned to the free default. No paid inference.
export function effectiveModel(model: { provider: Provider; modelId: string }): { provider: Provider; modelId: string } {
  if (!isFreeOnly()) return model;
  if (model.provider === "openrouter" && isFreeOpenRouterModel(model.modelId)) return model;
  if (model.provider === "kilo" && isFreeKiloModel(model.modelId)) return model;
  return { provider: "openrouter", modelId: FREE_MODEL_ID };
}
