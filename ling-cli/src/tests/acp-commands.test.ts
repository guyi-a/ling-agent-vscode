import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAvailableCommands,
  formatCustomCommandPrompt,
  formatOmpContextReport,
  formatSkillPrompt,
  locateSlashCommand,
  parseCommandsList,
  parseSkillsList,
  parseSlashCommand,
} from "../acp/commands.js";

test("parseSlashCommand handles whitespace, multiline args and prefixes", () => {
  assert.deepEqual(parseSlashCommand("/compact"), {
    name: "compact",
    args: "",
  });
  assert.deepEqual(parseSlashCommand("  /compact   "), {
    name: "compact",
    args: "",
  });
  assert.deepEqual(parseSlashCommand("/COMPACT  focus\nlines  "), {
    name: "COMPACT",
    args: "focus\nlines",
  });
  assert.deepEqual(parseSlashCommand("/skill-extra a \\/b\nc"), {
    name: "skill-extra",
    args: "a \\/b\nc",
  });
  assert.equal(parseSlashCommand("hello /skill"), null);
  assert.equal(parseSlashCommand("/"), null);
  assert.equal(parseSlashCommand("/compact/more"), null);
});

test("buildAvailableCommands validates, reserves and dedupes skills", () => {
  const { commands, skillNames } = buildAvailableCommands([
    { name: "my-skill", description: "Does useful things" },
    { name: "Bad_Name", description: "invalid" },
    { name: "compact", description: "shadow" },
    { name: "rename", description: "shadow" },
    { name: "clear", description: "host command" },
    { name: "model", description: "host command" },
    { name: "context", description: "host command" },
    { name: "plan", description: "shadow plan" },
    { name: "my-skill", description: "duplicate" },
    { name: "empty-desc", description: "   " },
    { name: "a".repeat(65), description: "too long" },
    { name: "second-skill", description: `  spaced\n description  ` },
    {
      name: "hinted-skill",
      description: "Takes a file",
      argumentHint: "[path] [--fix]",
    },
    {
      name: "hidden-skill",
      description: "Model only",
      userInvocable: false,
      argumentHint: "[query]",
    },
  ]);
  assert.deepEqual(
    commands.map((command) => command.name),
    [
      "compact",
      "rename",
      "context",
      "plan",
      "my-skill",
      "second-skill",
      "hinted-skill",
    ],
  );
  assert.equal(commands[0]?.description, "Compact the conversation context");
  assert.equal(Object.hasOwn(commands[0] ?? {}, "input"), false);
  assert.deepEqual(commands[1]?.input, { hint: "<title>" });
  assert.equal(commands[2]?.description, "Show context window usage breakdown");
  assert.equal(Object.hasOwn(commands[2] ?? {}, "input"), false);
  assert.deepEqual(commands[2]?._meta, { "orca/context-report": "omp-v1" });
  assert.equal(commands[3]?.description, "Enter Plan mode and create a development plan");
  assert.deepEqual(commands[3]?.input, { hint: "[task or technical design]" });
  assert.equal(Object.hasOwn(commands[0] ?? {}, "_meta"), false);
  assert.equal(Object.hasOwn(commands[1] ?? {}, "_meta"), false);
  assert.equal(commands[4]?.description, "Does useful things");
  assert.deepEqual(commands[4]?.input, { hint: "[arguments]" });
  assert.equal(commands[5]?.description, "spaced description");
  assert.deepEqual(commands[6]?.input, { hint: "[path] [--fix]" });
  assert.equal(
    commands.some((command) => command.name === "hidden-skill"),
    false,
  );
  assert.equal(skillNames.get("my-skill"), "my-skill");
  assert.equal(skillNames.get("second-skill"), "second-skill");
  assert.equal(skillNames.get("hinted-skill"), "hinted-skill");
  assert.equal(skillNames.get("hidden-skill"), "hidden-skill");
  assert.equal(skillNames.has("compact"), false);
  assert.equal(skillNames.has("context"), false);
  assert.equal(skillNames.has("plan"), false);
  assert.equal(skillNames.has("bad_name"), false);

  const noSkills = buildAvailableCommands([]);
  assert.deepEqual(
    noSkills.commands.map((command) => command.name),
    ["compact", "rename", "context", "plan"],
  );
  assert.deepEqual(noSkills.commands[2]?._meta, {
    "orca/context-report": "omp-v1",
  });

  const exitPlan = buildAvailableCommands([], { planMode: true });
  const planCommand = exitPlan.commands.find((command) => command.name === "plan");
  assert.equal(planCommand?.description, "Exit plan mode");
  assert.equal(Object.hasOwn(planCommand ?? {}, "input"), false);
});

test("parseSkillsList ignores invalid entries", () => {
  assert.deepEqual(parseSkillsList(null), []);
  assert.deepEqual(parseSkillsList({}), []);
  assert.deepEqual(
    parseSkillsList({
      skills: [
        { name: " alpha ", description: "  Alpha skill  " },
        { name: "bad", description: 1 },
        {
          name: "hinted",
          description: "Hinted",
          argumentHint: " [path]   [--fix] ",
          userInvocable: false,
          disableModelInvocation: true,
        },
        {
          name: "snake",
          description: "Snake fields",
          argument_hint: "[query]",
          user_invocable: "false",
        },
        null,
      ],
    }),
    [
      { name: "alpha", description: "Alpha skill" },
      {
        name: "hinted",
        description: "Hinted",
        argumentHint: "[path] [--fix]",
        userInvocable: false,
        disableModelInvocation: true,
      },
      {
        name: "snake",
        description: "Snake fields",
        argumentHint: "[query]",
        userInvocable: false,
      },
    ],
  );
});

test("locateSlashCommand finds commands after prepended context blocks", () => {
  assert.deepEqual(
    locateSlashCommand("/compact", ["/compact"], () => true),
    { command: { name: "compact", args: "" }, prefix: "" },
  );
  const context = "<orca_context>ctx</orca_context>";
  const located = locateSlashCommand(
    `${context}\n/my-skill do it`,
    [context, "/my-skill do it"],
    (name) => name === "my-skill",
  );
  assert.deepEqual(located, {
    command: { name: "my-skill", args: "do it" },
    prefix: context,
  });
  assert.equal(
    locateSlashCommand(
      `${context}\n/unknown do it`,
      [context, "/unknown do it"],
      (name) => name === "my-skill",
    ),
    null,
  );
  assert.equal(
    locateSlashCommand("plain text", ["plain text"], () => true),
    null,
  );
});

test("formatSkillPrompt keeps body, paths and multiline arguments", () => {
  const text = formatSkillPrompt(
    {
      ok: true,
      name: "my-skill",
      description: "Does useful things",
      body: "SKILL BODY",
      skill_path: "/tmp/skill",
      scripts_path: "/tmp/skill/scripts",
      truncated: true,
    },
    "first\nsecond \\/arg",
  );
  assert.notEqual(text, null);
  assert.equal(text?.includes("SKILL BODY"), true);
  assert.equal(text?.includes("Description: Does useful things"), true);
  assert.equal(text?.includes("Skill path: /tmp/skill"), true);
  assert.equal(text?.includes("Scripts path: /tmp/skill/scripts"), true);
  assert.equal(text?.includes("first\nsecond \\/arg"), true);
  assert.equal(text?.includes("[skill body truncated]"), true);
  assert.equal(
    formatSkillPrompt(
      { ok: true, name: "my-skill", body: "BODY" },
      "",
    )?.includes("User arguments:\n(none)"),
    true,
  );
  assert.equal(formatSkillPrompt({ ok: false }, ""), null);
  assert.equal(
    formatSkillPrompt({ ok: true, name: "my-skill", body: "" }, ""),
    null,
  );
});

test("formatSkillPrompt substitutes arguments and lists allowed tools", () => {
  const text = formatSkillPrompt(
    {
      ok: true,
      name: "review",
      description: "Review one file",
      body: "Review $1 using $ARGUMENTS, then ${2}.",
      skill_path: "/tmp/skills/review",
      allowed_tools: ["Read", "Grep"],
    },
    'src/app.ts "two words"',
  );
  assert.notEqual(text, null);
  assert.equal(
    text?.includes(
      'Review src/app.ts using src/app.ts "two words", then two words.',
    ),
    true,
  );
  assert.equal(text?.includes("Allowed tools: Read, Grep"), true);
  assert.equal(text?.includes("User arguments:"), false);

  const plain = formatSkillPrompt(
    { ok: true, name: "plain", body: "Plain body." },
    "some args",
  );
  assert.equal(plain?.includes("User arguments:\nsome args"), true);
});


test("formatOmpContextReport emits OMP-compatible context report rows", () => {
  const text = formatOmpContextReport({
    contextWindowTokens: 950_000,
    usedTokens: 748_200,
    thresholdTokens: 917_000,
    autocompactBufferTokens: 33_000,
    freeSpaceTokens: 168_800,
    categories: [
      { id: "messages", name: "Messages", tokens: 723_500 },
      { id: "system_prompt", name: "System prompt", tokens: 2_000 },
      { id: "system_tools", name: "System tools", tokens: 13_200 },
      { id: "memory_files", name: "Memory files", tokens: 6_650 },
      { id: "skills", name: "Skills", tokens: 2_850 },
      { id: "mcp_instructions", name: "MCP instructions", tokens: 0 },
      { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000 },
      { id: "free_space", name: "Free space", tokens: 168_800 },
    ],
  });
  assert.notEqual(text, null);
  const lines = text!.split("\n");
  assert.equal(lines[0], "Context window: 950000 tokens (79% used)");
  const row = /^ {2}(\S.*?) +\[[\u2588\u2591]+\] +\d+% +(\d+) tokens$/u;
  assert.match(lines[1]!, row);
  for (const line of lines.slice(1)) {
    assert.match(line, row);
  }
  assert.equal(text!.includes("MCP instructions"), false);
  assert.equal(text!.includes("Auto-compact buf"), true);
  assert.equal(text!.includes("33000 tokens"), true);
  assert.equal(text!.includes("Free"), true);
  assert.equal(text!.includes("168800 tokens"), true);
  const usedRows = lines
    .slice(1)
    .filter(
      (line) =>
        !line.includes("Auto-compact buf") && !/ Free +\[/u.test(line),
    )
    .map((line) => Number(row.exec(line)![2]));
  assert.equal(
    usedRows.reduce((sum, tokens) => sum + tokens, 0),
    748_200,
  );
  assert.equal(formatOmpContextReport(null), null);
  assert.equal(
    formatOmpContextReport({ contextWindowTokens: 0, categories: [] }),
    null,
  );
});

test("buildAvailableCommands gives custom commands precedence over skills", () => {
  const result = buildAvailableCommands(
    [
      { name: "review", description: "Skill review", argumentHint: "[skill]" },
      { name: "shared", description: "Shared skill" },
      { name: "deploy", description: "Skill deploy" },
      { name: "hidden-skill", description: "Hidden", userInvocable: false },
    ],
    {
      commands: [
        {
          name: "review",
          description: "Custom review",
          argumentHint: "[path]",
        },
        { name: "deploy", description: "Custom deploy" },
        { name: "compact", description: "shadow builtin" },
        { name: "skills-local", description: "No collision" },
        { name: "Bad_Name", description: "invalid" },
        { name: "empty-desc", description: "   " },
        { name: "review", description: "duplicate" },
      ],
    },
  );
  assert.deepEqual(
    result.commands.map((command) => command.name),
    [
      "compact",
      "rename",
      "context",
      "plan",
      "review",
      "deploy",
      "skills-local",
      "shared",
    ],
  );
  const review = result.commands.find(
    (command) => command.name === "review",
  );
  assert.equal(review?.description, "Custom review");
  assert.deepEqual(review?.input, { hint: "[path]" });
  const deploy = result.commands.find(
    (command) => command.name === "deploy",
  );
  assert.equal(deploy?.description, "Custom deploy");
  assert.deepEqual(deploy?.input, { hint: "[arguments]" });
  assert.equal(result.commandNames.get("review"), "review");
  assert.equal(result.commandNames.get("deploy"), "deploy");
  assert.equal(result.commandNames.has("shared"), false);
  assert.equal(result.commandNames.has("compact"), false);
  assert.equal(result.skillNames.has("review"), false);
  assert.equal(result.skillNames.has("deploy"), false);
  assert.equal(result.skillNames.get("shared"), "shared");
  assert.equal(result.skillNames.get("hidden-skill"), "hidden-skill");

  const commandOnly = buildAvailableCommands([], {
    commands: [{ name: "review", description: "Custom review" }],
  });
  assert.equal(commandOnly.commandNames.get("review"), "review");
});

test("parseCommandsList ignores invalid entries", () => {
  assert.deepEqual(parseCommandsList(null), []);
  assert.deepEqual(parseCommandsList({}), []);
  assert.deepEqual(
    parseCommandsList({
      commands: [
        { name: " review ", description: "  Review code  " },
        { name: "bad", description: 1 },
        {
          name: "hinted",
          description: "Hinted",
          argumentHint: " [path]   [--fix] ",
        },
        {
          name: "snake",
          description: "Snake fields",
          argument_hint: "[query]",
        },
        null,
      ],
    }),
    [
      { name: "review", description: "Review code" },
      { name: "hinted", description: "Hinted", argumentHint: "[path] [--fix]" },
      { name: "snake", description: "Snake fields", argumentHint: "[query]" },
    ],
  );
});

test("formatCustomCommandPrompt renders placeholders and arguments", () => {
  const expanded = formatCustomCommandPrompt(
    {
      ok: true,
      name: "review",
      description: "Review a change",
      body: "Review $1 using $ARGUMENTS, then ${2}.",
      command_path: "/tmp/commands/review.md",
    },
    'src/app.ts "two words"',
  );
  assert.notEqual(expanded, null);
  assert.equal(expanded?.startsWith("The user invoked custom command `review`."), true);
  assert.equal(expanded?.includes("Description: Review a change"), true);
  assert.equal(
    expanded?.includes(
      'Review src/app.ts using src/app.ts "two words", then two words.',
    ),
    true,
  );
  assert.equal(expanded?.includes("User arguments:"), false);
  assert.equal(expanded?.includes("/tmp/commands/review.md"), false);

  const plain = formatCustomCommandPrompt(
    { ok: true, name: "plain", body: "Plain body.", truncated: true },
    "some args",
  );
  assert.equal(plain?.includes("User arguments:\nsome args"), true);
  assert.equal(plain?.includes("Command instructions:\nPlain body."), true);
  assert.equal(plain?.includes("[command body truncated]"), true);
  const empty = formatCustomCommandPrompt(
    { ok: true, name: "plain", body: "Plain body." },
    "",
  );
  assert.equal(empty?.includes("User arguments:\n(none)"), true);
  assert.equal(formatCustomCommandPrompt({ ok: false }, "x"), null);
  assert.equal(
    formatCustomCommandPrompt({ ok: true, name: "empty", body: "" }, "x"),
    null,
  );
});
