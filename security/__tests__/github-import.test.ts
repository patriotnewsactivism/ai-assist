import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRepoUrl } from "../../engine/github.js";

test("GitHub import accepts the mixed-case hostname from the mobile screenshot", () => {
  assert.deepEqual(parseRepoUrl("https://GitHub.com/patriotnewsactivism/apex"), {
    owner: "patriotnewsactivism", repo: "apex",
  });
});

test("GitHub hostname matching preserves owner and repository identifiers", () => {
  assert.deepEqual(parseRepoUrl("https://GITHUB.COM/PatriotNewsActivism/Apex.git"), {
    owner: "PatriotNewsActivism", repo: "Apex",
  });
});
