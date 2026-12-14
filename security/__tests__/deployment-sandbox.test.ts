import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";

// Fail before touching disk even on the RED run: generated code must never execute.
const mkdir = mock.method(fs, "mkdtemp", async () => { throw new Error("filesystem touched"); });
syncBuiltinESMExports();
const { runSandbox } = await import("../../engine/sandbox.js");

test("disabled sandbox returns an honest skipped result before creating files or running code", async () => {
  process.env.THINKTANK_SANDBOX = "disabled";
  const result = await runSandbox([{ path: "package.json", content: '{"scripts":{"test":"exit 42"}}' }]);
  assert.equal(mkdir.mock.callCount(), 0);
  assert.equal(result.dir, "");
  assert.equal(result.filesWritten, 0);
  assert.deepEqual(result.builds, []);
  assert.match(result.summary, /disabled/i);
  assert.match(result.summary, /not (written|executed)|no files|no code/i);
  assert.doesNotMatch(result.summary, /successful|passed|✅/);
});

test("sandbox remains enabled unless explicitly disabled", async () => {
  delete process.env.THINKTANK_SANDBOX;
  await assert.rejects(runSandbox([]), /filesystem touched/);
  assert.equal(mkdir.mock.callCount(), 1);
});
