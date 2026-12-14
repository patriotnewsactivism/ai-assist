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

export function effectiveModel(model: { provider: Provider; modelId: string }): { provider: Provider; modelId: string } {
  return isFreeOnly() ? { provider: "openrouter", modelId: FREE_MODEL_ID } : model;
}
