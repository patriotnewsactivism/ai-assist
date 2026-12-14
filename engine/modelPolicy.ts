import type { Provider } from "./types.js";

export const FREE_MODEL_ID = "nvidia/nemotron-3.5-super-vl:free";
export function isFreeOnly(): boolean {
  return process.env["THINKTANK_FREE_ONLY"] === "true";
}

export function effectiveModel(model: { provider: Provider; modelId: string }): { provider: Provider; modelId: string } {
  return isFreeOnly() ? { provider: "openrouter", modelId: FREE_MODEL_ID } : model;
}
