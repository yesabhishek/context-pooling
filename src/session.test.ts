import { mkdirSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  encodeClaudeProjectPath,
  forEachLine,
  listSessionCandidates,
  parseAntigravitySession,
  parseClaudeSession,
  parseCodexSession,
  parseGeminiSession,
  resolveSessionSource
} from "./session.js";
import { antigravity, claude, codex, gemini, isolateEnv, tempDir, writeJsonl } from "./test-helpers.js";
import type { CtxError } from "./util.js";

let env: ReturnType<typeof isolateEnv>;
beforeEach(() => {
  env = isolateEnv();
});

describe("Claude sessions", () => {
  it("keeps tool results out of the user's messages", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Add retry logic to the webhook handler."),
      claude.assistant(cwd, [claude.toolUse("t1", "Bash", { command: "npm test" })]),
      claude.user(cwd, [claude.toolResult("t1", "Tests  12 passed (12)")]),
      claude.assistant(cwd, [claude.text("Retries are in place and tests pass.")])
    ]);

    const session = parseClaudeSession(path);
    const users = session.transcript.filter((entry) => entry.role === "user").map((entry) => entry.text);

    expect(users).toEqual(["Add retry logic to the webhook handler."]);
    expect(session.commands).toMatchObject([{ command: "npm test", status: "passed", exitCode: 0 }]);
  });

  it("records failed commands with their exit code and first error line", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Fix the build."),
      claude.assistant(cwd, [claude.toolUse("t1", "Bash", { command: "npm run build" })]),
      claude.user(cwd, [claude.toolResult("t1", "Exit code 2\nsrc/a.ts(3,1): error TS2304: Cannot find name 'foo'.", true)])
    ]);

    const [run] = parseClaudeSession(path).commands!;
    expect(run).toMatchObject({ status: "failed", exitCode: 2 });
    expect(run.errorLine).toContain("error TS2304");
  });

  it("tracks the agent's plan, edits, title, and slash commands", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      { type: "custom-title", customTitle: "Webhook retries", sessionId: "claude-session" },
      claude.user(cwd, "<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>billing</command-args>"),
      claude.user(cwd, "<local-command-stdout>noise</local-command-stdout>"),
      claude.user(cwd, "hidden", { isMeta: true }),
      claude.assistant(cwd, [
        claude.toolUse("p1", "TodoWrite", {
          todos: [
            { content: "Add backoff helper", status: "completed", activeForm: "Adding" },
            { content: "Wire retries into handler", status: "in_progress", activeForm: "Wiring" },
            { content: "Add tests", status: "pending", activeForm: "Testing" }
          ]
        }),
        claude.toolUse("e1", "Edit", { file_path: join(cwd, "src/retry.ts"), old_string: "a", new_string: "b" })
      ])
    ]);

    const session = parseClaudeSession(path);
    expect(session.threadName).toBe("Webhook retries");
    expect(session.transcript.filter((entry) => entry.role === "user").map((entry) => entry.text)).toEqual(["/review billing"]);
    expect(session.plan?.map((item) => item.status)).toEqual(["completed", "in_progress", "pending"]);
    expect(session.edits?.[0].path).toBe(join(cwd, "src/retry.ts"));
  });

  it("applies incremental plan updates", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.assistant(cwd, [
        claude.toolUse("p1", "mcp__ccd_turn__update_plan", { items: [{ content: "One", status: "in_progress" }, { content: "Two", status: "pending" }] }),
        claude.toolUse("p2", "mcp__ccd_turn__update_plan", { advance: true })
      ])
    ]);
    expect(parseClaudeSession(path).plan).toEqual([
      { text: "One", status: "completed" },
      { text: "Two", status: "in_progress" }
    ]);
  });

  it("keeps prompts typed while Claude was still working", () => {
    const cwd = tempDir("work");
    const queued = (prompt: unknown, extra: Record<string, unknown> = {}) => ({
      type: "attachment",
      uuid: `q-${JSON.stringify(prompt).length}`,
      sessionId: "claude-session",
      cwd,
      attachment: { type: "queued_command", prompt, commandMode: "prompt", origin: { kind: "human" }, ...extra }
    });
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Add retries."),
      claude.assistant(cwd, [claude.text("Working on it.")]),
      queued("Also cap the delay at 30 seconds."),
      queued([{ type: "text", text: "Match this design." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]),
      queued("<task-notification>done</task-notification>", { commandMode: "task-notification", origin: { kind: "task-notification" } }),
      queued("Internal nudge", { isMeta: true }),
      queued("Please rebase first.", { origin: { kind: "peer", from: "other" } })
    ]);

    const session = parseClaudeSession(path);
    expect(session.transcript.filter((entry) => entry.role === "user").map((entry) => entry.text)).toEqual([
      "Add retries.",
      "Also cap the delay at 30 seconds.",
      "Match this design.\n[1 image attached, not included here]"
    ]);
    // Another agent's message is kept, but never as something the user said.
    expect(session.transcript.at(-1)).toMatchObject({ role: "tool", text: "Message from another session: Please rebase first." });
  });

  it("records answers to questions and feedback on declined calls as the user's words", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Pick a database."),
      claude.assistant(cwd, [claude.toolUse("a1", "AskUserQuestion", { questions: [] }), claude.toolUse("a2", "Edit", { file_path: join(cwd, "db.ts") })]),
      claude.user(cwd, [claude.toolResult("a1", 'User has answered your questions: "Which database?"="SQLite".')], { toolUseResult: { questions: [], answers: { "Which database?": "SQLite" } } }),
      claude.user(cwd, [claude.toolResult("a2", "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nKeep db.ts as it is.", true)])
    ]);

    const session = parseClaudeSession(path);
    expect(session.transcript.filter((entry) => entry.role === "user").map((entry) => entry.text)).toEqual(["Pick a database.", "Which database? → SQLite", "Keep db.ts as it is."]);
    expect(session.edits).toEqual([]);
  });

  it("does not report declined or blocked commands as failed checks", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Run the tests."),
      claude.assistant(cwd, [claude.toolUse("t1", "Bash", { command: "npm test" })]),
      claude.user(cwd, [claude.toolResult("t1", "Permission to use Bash was denied.", true)]),
      claude.assistant(cwd, [claude.toolUse("t2", "Bash", { command: "npm run build" })]),
      claude.user(cwd, [claude.toolResult("t2", "Command timed out after 2m 0s", true)])
    ]);
    expect(parseClaudeSession(path).commands).toMatchObject([{ command: "npm run build", status: "failed" }]);
  });

  it("drops turns the user rewound", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Add a cache.", { uuid: "u1" }),
      claude.assistant(cwd, [claude.text("Which one?")]),
      claude.user(cwd, "Use Redis.", { uuid: "u2" }),
      claude.assistant(cwd, [claude.toolUse("e1", "Write", { file_path: join(cwd, "redis.ts") })]),
      { type: "last-prompt", leafUuid: null, rewound: true, cutUuid: "u2", sessionId: "claude-session" },
      claude.user(cwd, "Use an in-memory map.", { uuid: "u3" })
    ]);
    const session = parseClaudeSession(path);
    expect(session.transcript.map((entry) => entry.text)).toEqual(["Add a cache.", "Which one?", "Use an in-memory map."]);
    expect(session.edits).toEqual([]);
  });

  it("follows the task tools and the model in use", () => {
    const cwd = tempDir("work");
    const reply = (model: string, ...blocks: unknown[]) => {
      const record = claude.assistant(cwd, blocks);
      return { ...record, message: { ...record.message, model } };
    };
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, "Ship it."),
      reply("claude-opus-5-6", claude.toolUse("1", "TaskCreate", { subject: "Write tests" }), claude.toolUse("2", "TaskCreate", { subject: "Old idea" }), claude.toolUse("3", "TaskCreate", { subject: "Release" })),
      reply("<synthetic>", claude.text("Interrupted once.")),
      reply("claude-sonnet-5-6", claude.toolUse("4", "TaskUpdate", { taskId: "1", status: "completed" }), claude.toolUse("5", "TaskUpdate", { taskId: "2", status: "deleted" }), claude.toolUse("6", "TaskUpdate", { taskId: "3", status: "in_progress" }))
    ]);
    const session = parseClaudeSession(path);
    expect(session.plan).toEqual([
      { text: "Write tests", status: "completed" },
      { text: "Release", status: "in_progress" }
    ]);
    expect(session.models).toEqual(["claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("reads every entry of a very long session", () => {
    const cwd = tempDir("work");
    const filler = "é".repeat(300_000);
    const records: unknown[] = [];
    for (let index = 0; index < 40; index++) {
      records.push(claude.user(cwd, `Request number ${index}`), claude.assistant(cwd, [claude.toolUse(`t${index}`, "Read", { file_path: "a" })]), claude.user(cwd, [claude.toolResult(`t${index}`, filler)]));
    }
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), records);
    writeFileSync(path, '\n{"type":"user","mess', { flag: "a" });
    expect(statSync(path).size).toBeGreaterThan(20_000_000);

    const session = parseClaudeSession(path);
    expect(session.transcript.filter((entry) => entry.role === "user")).toHaveLength(40);
    // The half-written last line belongs to a running agent, not a damaged log.
    expect(session.stats).toMatchObject({ userMessages: 40, unreadable: 0 });
  });

  it("splits lines correctly across read chunks", () => {
    const path = join(tempDir("lines"), "x.txt");
    const long = "é😀".repeat(1_500_000);
    writeFileSync(path, `a\r\n\n${long}\nlast`);
    const lines: string[] = [];
    forEachLine(path, (line) => void lines.push(line));
    expect(lines.length).toBe(3);
    expect(lines[1] === long).toBe(true);
    expect([lines[0], lines[2]]).toEqual(["a", "last"]);
  });

  it("redacts secrets before shortening text, so none is cut in half", () => {
    const cwd = tempDir("work");
    const secret = "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ab";
    const path = writeJsonl(join(env.claudeHome, "s.jsonl"), [
      claude.user(cwd, `${"x ".repeat(735)}${secret} is the token`),
      claude.assistant(cwd, [claude.toolUse("t1", "Bash", { command: `${"echo a; ".repeat(47)}echo ${secret}` })]),
      claude.user(cwd, [claude.toolResult("t1", `Exit code 1\nerror: ${"y ".repeat(85)}${secret}`, true)])
    ]);
    expect(JSON.stringify(parseClaudeSession(path))).not.toContain("ghp_aBc");
  });

  it("encodes project folders the way Claude Code does", () => {
    expect(encodeClaudeProjectPath("/Users/a/my.app/web_ui")).toBe("-Users-a-my-app-web-ui");
  });
});

describe("Codex sessions", () => {
  it("reads typed items from current Codex logs", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.codexHome, "sessions/2026/10/19/rollout-2026-10-19T10-00-00-c1.jsonl"), [
      codex.meta("c1", cwd),
      { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "You are Codex, a coding agent." }] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Add dark mode." }] } },
      codex.userMessage("Add dark mode."),
      codex.command("cargo test", 101, "test result: FAILED. 1 failed"),
      codex.fileChange(join(cwd, "src/theme.rs")),
      codex.agentMessage("Dark mode is wired up; one test still fails.")
    ]);

    const session = parseCodexSession(path);
    expect(session.id).toBe("c1");
    expect(session.transcript.filter((entry) => entry.role !== "tool").map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "Add dark mode."],
      ["assistant", "Dark mode is wired up; one test still fails."]
    ]);
    expect(session.commands).toMatchObject([{ command: "cargo test", status: "failed", exitCode: 101 }]);
    expect(session.edits?.map((edit) => edit.path)).toEqual([join(cwd, "src/theme.rs")]);
  });

  it("reads older logs with function calls, outputs, and update_plan", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.codexHome, "sessions/old.jsonl"), [
      codex.meta("c2", cwd),
      { type: "event_msg", payload: { type: "user_message", message: "Speed up the importer." } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Speed up the importer." }] } },
      { type: "response_item", payload: { type: "function_call", name: "update_plan", arguments: JSON.stringify({ plan: [{ step: "Profile", status: "completed" }, { step: "Batch writes", status: "in_progress" }] }) } },
      { type: "response_item", payload: { type: "function_call", name: "shell", call_id: "x1", arguments: JSON.stringify({ command: ["bash", "-lc", "pytest -q"] }) } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "x1", output: JSON.stringify({ output: "3 passed", metadata: { exit_code: 0 } }) } },
      { type: "response_item", payload: { type: "function_call", name: "shell", call_id: "x2", arguments: JSON.stringify({ command: ["apply_patch", "*** Begin Patch\n*** Update File: importer.py\n@@\n*** End Patch"] }) } },
      { type: "event_msg", payload: { type: "agent_message", message: "Profiling done; batching next." } }
    ]);

    const session = parseCodexSession(path);
    expect(session.transcript.filter((entry) => entry.role === "user")).toHaveLength(1);
    expect(session.plan).toEqual([
      { text: "Profile", status: "completed" },
      { text: "Batch writes", status: "in_progress" }
    ]);
    expect(session.commands).toMatchObject([{ command: "pytest -q", status: "passed", exitCode: 0 }]);
    expect(session.edits?.map((edit) => edit.path)).toEqual(["importer.py"]);
  });
});

describe("Codex turns and items", () => {
  it("drops rolled-back turns and declined work, and keeps searches and models", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.codexHome, "sessions/x.jsonl"), [
      codex.meta("c1", cwd),
      { type: "turn_context", payload: { cwd, model: "gpt-5.5-codex" } },
      codex.userMessage("Add search."),
      codex.item({ type: "Extension", kind: "webSearch", query: "sqlite fts5" }),
      codex.item({ type: "Reasoning", summary_text: ["private"] }),
      codex.userMessage("Use Elasticsearch."),
      codex.fileChange(join(cwd, "elastic.ts")),
      { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
      codex.userMessage("Use FTS5."),
      codex.item({ type: "CommandExecution", command: ["/bin/zsh", "-lc", "npm test"], status: "declined" }),
      codex.item({ type: "FileChange", changes: { [join(cwd, "no.ts")]: { type: "update" } }, status: "declined" })
    ]);
    const session = parseCodexSession(path);
    expect(session.transcript.map((entry) => entry.text)).toEqual(["Add search.", "webSearch: sqlite fts5", "Use FTS5.", "Shell: npm test (declined)"]);
    expect(session.edits).toEqual([]);
    expect(session.commands).toEqual([]);
    expect(session.models).toEqual(["gpt-5.5-codex"]);
  });
});

describe("Gemini sessions", () => {
  it("reads prompts, replies, commands, edits, and to-dos", () => {
    const cwd = tempDir("work");
    const chats = gemini.project(env.geminiHome, cwd);
    const todos = [
      { description: "Add limiter middleware", status: "completed" },
      { description: "Wire it into the router", status: "in_progress" },
      { description: "Load test", status: "blocked" },
      { description: "Old idea", status: "cancelled" }
    ];
    const calls = [
      gemini.tool("w1", "write_todos", { todos }, "Updated todos"),
      gemini.tool("e1", "replace", { file_path: join(cwd, "src/limit.ts"), old_string: "a", new_string: "b" }, "Edited"),
      gemini.tool("e2", "write_file", { file_path: join(cwd, "src/rejected.ts"), content: "x" }, "", "cancelled"),
      gemini.shell("s1", "npm test", 1, "FAIL src/limit.test.ts\n1 failed, 4 passed"),
      gemini.shell("s2", "npm run lint", 0, "")
    ];
    const path = writeJsonl(join(chats, "session-2026-10-19T10-00-g1aaaaaa.jsonl"), [
      gemini.meta("g1aaaaaa-0000", cwd),
      gemini.user("env", "<session_context>\nThis is the Gemini CLI. We are setting up the context for our chat.\n</session_context>"),
      gemini.user("u1", [{ text: "Add rate limiting to the API, see @src/app.ts" }, { text: "\n--- Content from referenced files ---" }, { text: "export const app = 1;" }]),
      gemini.reply("g1", "I'll add a limiter.", calls.slice(0, 2)),
      // Gemini CLI rewrites a message in place as its tool calls complete.
      gemini.reply("g1", "I'll add a limiter.", calls),
      { $set: { lastUpdated: "2026-10-19T10:02:00.000Z" } },
      gemini.user("tr", [{ functionResponse: { id: "s1", name: "run_shell_command", response: { output: "Output: 1 failed" } } }]),
      { id: "i1", timestamp: "2026-10-19T10:02:00.000Z", type: "info", content: "Request cancelled." },
      gemini.reply("g2", "The limiter is wired in; one test still fails.")
    ]);

    const session = parseGeminiSession(path);
    expect(session.source).toBe("gemini");
    expect(session.id).toBe("g1aaaaaa-0000");
    expect(session.cwd).toBe(cwd);
    expect(session.transcript.filter((entry) => entry.role !== "tool").map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "Add rate limiting to the API, see @src/app.ts"],
      ["assistant", "I'll add a limiter."],
      ["assistant", "The limiter is wired in; one test still fails."]
    ]);
    expect(session.commands).toMatchObject([
      { command: "npm test", status: "failed", exitCode: 1 },
      { command: "npm run lint", status: "passed", exitCode: 0 }
    ]);
    expect(session.commands?.[0].errorLine).toContain("FAIL");
    expect(session.edits?.map((edit) => edit.path)).toEqual([join(cwd, "src/limit.ts")]);
    expect(session.plan).toEqual([
      { text: "Add limiter middleware", status: "completed" },
      { text: "Wire it into the router", status: "in_progress" },
      { text: "Load test", status: "pending" }
    ]);
  });

  it("prefers what the user typed over @file expansions", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(gemini.project(env.geminiHome, cwd), "session-x.jsonl"), [
      gemini.meta("g2", cwd),
      gemini.user("u1", [{ text: "Explain this file\n--- Content from referenced files ---\nbody" }], { displayContent: [{ text: "Explain @README.md" }] })
    ]);
    expect(parseGeminiSession(path).transcript.map((entry) => entry.text)).toEqual(["Explain @README.md"]);
  });

  it("replays rewinds and metadata updates", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(gemini.project(env.geminiHome, cwd), "session-r.jsonl"), [
      gemini.meta("g3", cwd),
      gemini.user("u1", "Add caching."),
      gemini.reply("g1", "Added an LRU cache."),
      gemini.user("u2", "Actually use Redis."),
      gemini.reply("g2", "Switched to Redis."),
      { $rewindTo: "u2" },
      gemini.user("u3", "Keep the LRU cache but add a TTL."),
      { $set: { summary: "LRU cache with TTL" } }
    ]);

    const session = parseGeminiSession(path);
    expect(session.threadName).toBe("LRU cache with TTL");
    expect(session.transcript.map((entry) => entry.text)).toEqual(["Add caching.", "Added an LRU cache.", "Keep the LRU cache but add a TTL."]);
  });

  it("reads single-file JSON chats from older Gemini CLI builds", () => {
    const cwd = tempDir("work");
    const path = join(gemini.project(env.geminiHome, cwd), "session-2026-01-05T09-30-legacy00.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...gemini.meta("legacy00-1111", cwd),
        messages: [gemini.user("u1", "Port the CLI to Bun."), gemini.reply("g1", "Done; tests pass.", [gemini.shell("s1", "bun test", 0, "12 pass")])]
      })
    );

    const session = resolveSessionSource({ cwd, session: path });
    expect(session).toMatchObject({ source: "gemini", id: "legacy00-1111", matchedCwd: true });
    expect(session.commands).toMatchObject([{ command: "bun test", status: "passed", exitCode: 0 }]);
  });
});

describe("Antigravity sessions", () => {
  const { cleared, canceled } = antigravity.STATUS;

  it("reads prompts, replies, commands, and edits from typed and generic steps", () => {
    const cwd = tempDir("work");
    const path = antigravity.conversation(env.antigravityHome, "a1b2c3d4-0000", cwd, [
      // Compacted turns keep their metadata but lose their payload.
      antigravity.userInput("", cleared),
      antigravity.reply("", cleared),
      antigravity.runCommand("npm run lint", undefined, "", { status: cleared }),
      antigravity.checkpoint("### 1. Outstanding User Requests\n- Fix the flaky upload test"),
      antigravity.systemMessage("Conversation resumed."),
      antigravity.userInput("Fix the flaky upload test."),
      antigravity.reply("Running the tests first."),
      antigravity.runCommand("npm test", 1, "FAIL src/upload.test.ts\n1 failed, 11 passed"),
      antigravity.edit("replace_file_content", join(cwd, "src/upload.ts")),
      antigravity.edit("write_to_file", join(env.antigravityHome, "brain/a1b2c3d4-0000/implementation_plan.md")),
      antigravity.edit("multi_replace_file_content", join(cwd, "src/rejected.ts"), canceled),
      antigravity.tool("view_file", { AbsolutePath: join(cwd, "src/upload.ts") }),
      antigravity.genericCommand("npm test -- upload", 0, "Tests  12 passed (12)"),
      antigravity.cancelledCommand("npm run e2e"),
      antigravity.reply("Fixed; the upload tests pass.")
    ]);

    const session = parseAntigravitySession(path);
    expect(session).toMatchObject({ source: "antigravity", id: "a1b2c3d4-0000", cwd });
    expect(session.transcript.filter((entry) => entry.role !== "tool").map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "Fix the flaky upload test."],
      ["assistant", "Running the tests first."],
      ["assistant", "Fixed; the upload tests pass."]
    ]);
    expect(session.commands).toMatchObject([
      { command: "npm run lint", status: "unknown" },
      { command: "npm test", status: "failed", exitCode: 1 },
      { command: "npm test -- upload", status: "passed", exitCode: 0 }
    ]);
    expect(session.commands?.[1].errorLine).toContain("FAIL src/upload.test.ts");
    expect(session.edits?.map((edit) => edit.path)).toEqual([join(cwd, "src/upload.ts")]);
    expect(session.compactSummary).toContain("Outstanding User Requests");
    expect(session.threadName).toBe("Fix the flaky upload test.");
  });

  it("matches a background command with its later status report", () => {
    const cwd = tempDir("work");
    const path = antigravity.conversation(env.antigravityHome, "bg", cwd, [
      antigravity.runCommand("npm run build", undefined, "", { commandId: "cmd-7" }),
      antigravity.commandStatus("cmd-7", 2, "error TS2304: Cannot find name 'foo'.")
    ]);
    expect(parseAntigravitySession(path).commands).toMatchObject([{ command: "npm run build", status: "failed", exitCode: 2 }]);
  });

  it("finds conversations through agy's index and skips subagents", () => {
    const cwd = tempDir("work");
    antigravity.index(env.antigravityHome, [
      { id: "main0000-1111", title: "Fix Flaky Upload Test", workspace: cwd },
      { id: "sub00000-2222", title: "Explore the repo", workspace: cwd, parentId: "main0000-1111" }
    ]);
    antigravity.conversation(env.antigravityHome, "main0000-1111", cwd, [antigravity.userInput("Fix the flaky upload test.")]);
    antigravity.conversation(env.antigravityHome, "sub00000-2222", cwd, [antigravity.userInput("Explore the repo")], { parentId: "main0000-1111" });
    // Not in the index yet: the conversation's own metadata names its workspace.
    antigravity.conversation(env.antigravityHome, "fresh000-3333", tempDir("other"), [antigravity.userInput("Add dark mode")]);

    const candidates = listSessionCandidates({ cwd, from: "antigravity" });
    expect(candidates.map((candidate) => [candidate.id, candidate.matchedCwd, candidate.title])).toEqual([
      ["main0000-1111", true, "Fix Flaky Upload Test"],
      ["fresh000-3333", false, "Add dark mode"]
    ]);
    expect(resolveSessionSource({ cwd })).toMatchObject({ source: "antigravity", id: "main0000-1111", threadName: "Fix Flaky Upload Test" });
    expect(resolveSessionSource({ cwd, session: "sub00000" }).id).toBe("sub00000-2222");
  });

  it("dates a conversation by its WAL only when the WAL holds new steps", () => {
    const cwd = tempDir("work");
    const path = antigravity.conversation(env.antigravityHome, "dated", cwd, [antigravity.userInput("Hello there")]);
    // Whole seconds, so the time survives the filesystem's rounding.
    const later = new Date(Math.floor(Date.now() / 1000) * 1000 + 60 * 60 * 1000);
    writeFileSync(`${path}-wal`, "");
    utimesSync(`${path}-wal`, later, later);
    expect(listSessionCandidates({ cwd, from: "antigravity" })[0].updatedAt).toBe(statSync(path).mtime.toISOString());
    writeFileSync(`${path}-wal`, "new steps");
    utimesSync(`${path}-wal`, later, later);
    expect(listSessionCandidates({ cwd, from: "antigravity" })[0].updatedAt).toBe(later.toISOString());
  });

  it("never writes next to agy's databases", () => {
    const cwd = tempDir("work");
    const path = antigravity.conversation(env.antigravityHome, "ro", cwd, [antigravity.userInput("Hello there")]);
    listSessionCandidates({ cwd, from: "antigravity" });
    resolveSessionSource({ cwd, session: path });
    expect(readdirSync(join(env.antigravityHome, "conversations"))).toEqual(["ro.db"]);
  });
});

describe("session discovery", () => {
  it("skips Codex subagent and reviewer threads", () => {
    const cwd = tempDir("work");
    writeJsonl(join(env.codexHome, "sessions/a.jsonl"), [codex.meta("main", cwd), codex.userMessage("Main task")]);
    writeJsonl(join(env.codexHome, "sessions/b.jsonl"), [codex.meta("sub", cwd, { thread_source: "subagent", source: { subagent: { thread_spawn: {} } } })]);
    writeJsonl(join(env.codexHome, "sessions/c.jsonl"), [codex.meta("review", cwd, { thread_source: "guardian_review", source: { subagent: { other: "guardian" } } })]);

    expect(listSessionCandidates({ cwd }).map((candidate) => candidate.id)).toEqual(["main"]);
    expect(resolveSessionSource({ cwd, from: "codex" }).id).toBe("main");
  });

  it("skips Claude subagent transcripts", () => {
    const cwd = tempDir("work");
    const project = join(env.claudeHome, "projects", encodeClaudeProjectPath(cwd));
    writeJsonl(join(project, "main.jsonl"), [claude.user(cwd, "Main task")]);
    writeJsonl(join(project, "main/subagents/agent-1.jsonl"), [claude.user(cwd, "Explore the repo", { isSidechain: true, sessionId: "agent-1" })]);

    expect(listSessionCandidates({ cwd, from: "claude" })).toHaveLength(1);
  });

  it("matches sessions started anywhere inside the repository", () => {
    const repo = tempDir("repo");
    writeJsonl(join(env.codexHome, "sessions/a.jsonl"), [codex.meta("nested", join(repo, "packages/api"))]);
    expect(resolveSessionSource({ cwd: repo, repoRoot: repo, from: "codex" }).id).toBe("nested");
  });

  it("explains how to recover when no session matches", () => {
    const cwd = tempDir("work");
    writeJsonl(join(env.codexHome, "sessions/a.jsonl"), [codex.meta("elsewhere", tempDir("other"))]);
    expect(() => resolveSessionSource({ cwd })).toThrowError(/No Codex, Claude, Gemini, or Antigravity session found/);
  });

  it("asks which agent to use when both were just active", () => {
    const cwd = tempDir("work");
    writeJsonl(join(env.codexHome, "sessions/a.jsonl"), [codex.meta("codex-1", cwd)]);
    writeJsonl(join(env.claudeHome, "projects", encodeClaudeProjectPath(cwd), "c.jsonl"), [claude.user(cwd, "Hi there")]);
    expect(() => resolveSessionSource({ cwd })).toThrowError(/both active/);
    expect(resolveSessionSource({ cwd, from: "claude" }).source).toBe("claude");
  });

  it("finds Gemini sessions by project folder and skips subagent chats", () => {
    const cwd = tempDir("work");
    const chats = gemini.project(env.geminiHome, cwd);
    writeJsonl(join(chats, "session-2026-10-19T10-00-main0000.jsonl"), [gemini.meta("main0000-aaaa", cwd), gemini.user("u1", "Add rate limiting")]);
    writeJsonl(join(chats, "main0000-aaaa", "sub-1.jsonl"), [gemini.meta("sub-1", cwd, { kind: "subagent" }), gemini.user("u1", "Explore the repo")]);
    writeJsonl(join(gemini.project(env.geminiHome, tempDir("other"), "other"), "session-x.jsonl"), [gemini.meta("elsewhere", "/elsewhere")]);

    const candidates = listSessionCandidates({ cwd, from: "gemini" });
    expect(candidates.filter((candidate) => candidate.matchedCwd).map((candidate) => [candidate.id, candidate.title])).toEqual([["main0000-aaaa", "Add rate limiting"]]);
    expect(candidates.map((candidate) => candidate.id)).not.toContain("sub-1");
    expect(resolveSessionSource({ cwd }).source).toBe("gemini");
    expect(resolveSessionSource({ cwd, session: "sub-1" }).id).toBe("sub-1");
  });

  it("matches hash-named Gemini project folders by project hash", () => {
    const cwd = realpathSync(tempDir("work"));
    const chats = join(env.geminiHome, "tmp", "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0", "chats");
    mkdirSync(chats, { recursive: true });
    writeFileSync(join(chats, "session-old.json"), JSON.stringify({ ...gemini.meta("hashed", cwd), messages: [gemini.user("u1", "Fix the flaky test")] }));
    expect(resolveSessionSource({ cwd, from: "gemini" })).toMatchObject({ id: "hashed", cwd, matchedCwd: true });
  });

  it("asks which agent to use when several were just active", () => {
    const cwd = tempDir("work");
    writeJsonl(join(env.codexHome, "sessions/a.jsonl"), [codex.meta("codex-1", cwd)]);
    writeJsonl(join(env.claudeHome, "projects", encodeClaudeProjectPath(cwd), "c.jsonl"), [claude.user(cwd, "Hi there")]);
    writeJsonl(join(gemini.project(env.geminiHome, cwd), "session-g.jsonl"), [gemini.meta("gemini-1", cwd)]);
    const error = (() => {
      try {
        resolveSessionSource({ cwd });
      } catch (caught) {
        return caught as CtxError;
      }
    })();
    expect(error?.message).toMatch(/^(?:Codex|Claude|Gemini), (?:Codex|Claude|Gemini), and (?:Codex|Claude|Gemini) were all active/);
    expect(error?.hint).toMatch(/^Re-run with --from \w+ \(most recent\), --from \w+, or --from \w+\.$/);
    expect(resolveSessionSource({ cwd, from: "gemini" }).id).toBe("gemini-1");
  });

  it("finds Claude sessions from subfolders, and from every folder with all", () => {
    const repo = realpathSync(tempDir("repo"));
    const elsewhere = realpathSync(tempDir("elsewhere"));
    mkdirSync(join(repo, "packages/api"), { recursive: true });
    const session = (cwd: string, id: string) =>
      writeJsonl(join(env.claudeHome, "projects", encodeClaudeProjectPath(cwd), `${id}.jsonl`), [claude.user(cwd, `Work in ${id}`, { sessionId: id })]);
    session(repo, "root-session");
    session(join(repo, "packages/api"), "api-session");
    session(elsewhere, "other-session");

    const ids = (all?: boolean) => listSessionCandidates({ cwd: repo, repoRoot: repo, from: "claude", all }).map((candidate) => candidate.id).sort();
    expect(ids()).toEqual(["api-session", "root-session"]);
    expect(ids(true)).toEqual(["api-session", "other-session", "root-session"]);
    expect(resolveSessionSource({ cwd: repo, repoRoot: repo, session: "other-session" }).matchedCwd).toBe(false);
  });

  it("finds this repo's session behind hundreds of newer ones", () => {
    const cwd = tempDir("work");
    const old = writeJsonl(join(env.codexHome, "sessions/old.jsonl"), [codex.meta("mine", cwd)]);
    utimesSync(old, new Date(0), new Date(0));
    for (let index = 0; index < 230; index++) writeJsonl(join(env.codexHome, `sessions/n${index}.jsonl`), [codex.meta(`n${index}`, "/elsewhere")]);
    expect(resolveSessionSource({ cwd, from: "codex" }).id).toBe("mine");
  });

  it("refuses an id prefix that matches several sessions", () => {
    const cwd = tempDir("work");
    for (const id of ["abc-1", "abc-2"]) writeJsonl(join(env.codexHome, `sessions/${id}.jsonl`), [codex.meta(id, cwd)]);
    expect(() => resolveSessionSource({ cwd, session: "abc" })).toThrow('"abc" matches 2 sessions.');
    expect(resolveSessionSource({ cwd, session: "abc-1" }).id).toBe("abc-1");
  });

  it("resolves an explicit session by path or id prefix", () => {
    const cwd = tempDir("work");
    const path = writeJsonl(join(env.codexHome, "sessions/x.jsonl"), [codex.meta("01a15320-abcd", cwd)]);
    expect(resolveSessionSource({ cwd, session: path }).matchedCwd).toBe(true);
    expect(resolveSessionSource({ cwd, session: "01a15320" }).id).toBe("01a15320-abcd");
  });
});
