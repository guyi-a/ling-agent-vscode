import assert from "node:assert/strict";
import test from "node:test";

import { parseArgs } from "../args.js";

test("parses --prompt into the initial task", () => {
  const parsed = parseArgs(["--prompt", "列出当前目录"]);
  assert.equal(parsed.prompt, "列出当前目录");
  assert.equal(parsed.check, false);
  assert.equal(parsed.resume, false);
});

test("keeps the prompt verbatim, including leading dashes and spaces", () => {
  assert.equal(parseArgs(["--prompt", "-fix  the build"]).prompt, "-fix  the build");
});

test("combines --prompt with --resume and workspace", () => {
  const parsed = parseArgs([
    "-w",
    "/tmp/demo",
    "--resume",
    "--prompt",
    "继续上次的任务",
  ]);
  assert.equal(parsed.workspace, "/tmp/demo");
  assert.equal(parsed.resume, true);
  assert.equal(parsed.prompt, "继续上次的任务");
});

test("rejects an empty --prompt", () => {
  assert.throws(
    () => parseArgs(["--prompt", "   "]),
    /--prompt requires a non-empty value/,
  );
});

test("rejects --prompt together with --check", () => {
  assert.throws(
    () => parseArgs(["--prompt", "hi", "--check"]),
    /--prompt cannot be combined with --check/,
  );
});

test("still rejects positional prompts", () => {
  assert.throws(
    () => parseArgs(["列出当前目录"]),
    /Unexpected argument/,
  );
});

test("defaults leave prompt unset", () => {
  const parsed = parseArgs([]);
  assert.equal(parsed.prompt, undefined);
});
