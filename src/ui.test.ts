import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isLocalRequest, isValidContextPackBody, readRepoFileForView, startUi, type RunningUi } from "./ui.js";
import { openStore } from "./store.js";
import { claude, gitRepo, isolateEnv, tempDir, writeJsonl } from "./test-helpers.js";
import { encodeClaudeProjectPath } from "./session.js";
import type { HandoffPacket } from "./types.js";

function packet(id: string, task: string): HandoffPacket {
  const sections = { goal: "", currentStatus: [], completed: [], inProgress: [], todos: [], blockers: [], filesTouched: [], commandsRun: [], errors: [], decisions: [], doNotRepeat: [], nextBestAction: "Ship it." };
  return {
    id,
    task,
    createdAt: id === "h1" ? "2026-10-19T00:00:01.000Z" : "2026-10-19T00:00:02.000Z",
    repo: { repoPath: "/tmp/repo", isGitRepo: true, branch: "main", commit: "abc1234", dirtyFiles: [], diffStat: "", diffPatch: "", diffPatchTruncated: false, recentCommits: [] },
    sources: [],
    sections,
    markdown: `# Handoff: ${task}`,
    markdownPath: ""
  };
}

describe("file preview", () => {
  it("reads text files and redacts .env values", () => {
    const repo = tempDir("viewer");
    writeFileSync(join(repo, "app.ts"), "export const value = 1;\n");
    writeFileSync(join(repo, ".env.local"), "OPENAI_API_KEY=abc123\nPORT=3000\n");

    const result = readRepoFileForView(repo, "app.ts");
    const env = readRepoFileForView(repo, ".env.local");
    expect(result).toMatchObject({ ok: true, language: "typescript" });
    expect(env).toMatchObject({ ok: true, redacted: true });
    if (env.ok) expect(env.content).toBe("OPENAI_API_KEY=[redacted]\nPORT=3000\n");
  });

  it("refuses paths outside the repository, including through symlinks", () => {
    const repo = tempDir("viewer");
    const outside = tempDir("outside");
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    writeFileSync(join(repo, "image.png"), Buffer.from([0, 1, 2]));
    mkdirSync(join(repo, "docs"));
    symlinkSync(join(outside, "secret.txt"), join(repo, "docs/link.txt"));

    expect(readRepoFileForView(repo, "../secret.txt").ok).toBe(false);
    expect(readRepoFileForView(repo, join(outside, "secret.txt")).ok).toBe(false);
    expect(readRepoFileForView(repo, "docs/link.txt").ok).toBe(false);
    expect(readRepoFileForView(repo, "image.png").ok).toBe(false);
  });
});

describe("request guards", () => {
  it("accepts only local hosts and same-origin requests", () => {
    expect(isLocalRequest({ headers: { host: "127.0.0.1:4377", origin: "http://127.0.0.1:4377" } })).toBe(true);
    expect(isLocalRequest({ headers: { host: "localhost:4377" } })).toBe(true);
    expect(isLocalRequest({ headers: { host: "127.0.0.1:4377", origin: "https://example.com" } })).toBe(false);
    expect(isLocalRequest({ headers: { host: "attacker.example:4377" } })).toBe(false);
    expect(isLocalRequest({ headers: { host: "127.0.0.1:4377", origin: "http://127.0.0.1:9999" } })).toBe(false);
  });

  it("validates context pack bodies", () => {
    expect(isValidContextPackBody({ id: "p", name: "Bad", items: [{ id: "i" }] })).toBe(false);
    expect(
      isValidContextPackBody({
        id: "p",
        name: "Good",
        items: [
          {
            id: "i",
            blockId: "b",
            order: 0,
            enabled: true,
            block: {
              id: "b",
              sourceHandoffId: "h",
              sourceTask: "t",
              sourceCreatedAt: "2026-10-19T00:00:00.000Z",
              category: "decision",
              title: "Decision",
              text: "Use packs.",
              provenance: { kind: "user-authored", confidence: "high", source: "test" },
              estimatedChars: 10
            }
          }
        ]
      })
    ).toBe(true);
  });
});

describe("server", () => {
  let ui: RunningUi;
  let env: ReturnType<typeof isolateEnv>;
  beforeAll(async () => {
    env = isolateEnv();
    ui = await startUi({ port: 0, fallback: false });
  });
  afterAll(() => ui.close());

  const request = (path: string, init: RequestInit & { host?: string } = {}) =>
    fetch(`${ui.url}${path}`, { ...init, headers: { ...(init.host ? { host: init.host } : {}), ...(init.headers as Record<string, string>) } });

  it("serves the API with security headers", async () => {
    const response = await request("/api/tasks");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ tasks: [] });
  });

  it("rejects cross-origin writes and non-JSON bodies", async () => {
    const crossOrigin = await request("/api/context-packs", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
    const formPost = await request("/api/context-packs", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    const badJson = await request("/api/context-packs", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect([crossOrigin.status, formPost.status, badJson.status]).toEqual([403, 415, 400]);
  });

  it("reports status for the UI to poll", async () => {
    const status = (await (await request("/api/status")).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ handoffCount: 0, taskCount: 0, agents: { codex: false, claude: false, gemini: false, antigravity: false } });
    expect(typeof status.version).toBe("string");
  });

  it("lists handoff summaries and blocks for one handoff", async () => {
    const store = await openStore();
    store.saveHandoff(packet("h1", "billing"));
    store.saveHandoff(packet("h2", "search"));
    store.close();

    const list = (await (await request("/api/handoffs?view=list")).json()) as { handoffs: Record<string, unknown>[] };
    expect(list.handoffs.map((item) => item.id)).toEqual(["h2", "h1"]);
    expect(list.handoffs[0]).toMatchObject({ task: "search", repoName: "repo", nextAction: "Ship it." });
    expect(list.handoffs[0]).not.toHaveProperty("markdown");

    const blocks = (await (await request("/api/context-blocks?handoff=h1")).json()) as { blocks: { sourceHandoffId: string }[] };
    expect(blocks.blocks.length).toBeGreaterThan(0);
    expect(new Set(blocks.blocks.map((block) => block.sourceHandoffId))).toEqual(new Set(["h1"]));
    expect((await request("/api/context-blocks?handoff=missing")).status).toBe(404);

    const status = (await (await request("/api/status")).json()) as { handoffCount: number; latestAt: string };
    expect(status).toMatchObject({ handoffCount: 2, latestAt: "2026-10-19T00:00:02.000Z" });
  });

  it("lists sessions and captures one by id", async () => {
    const repo = gitRepo();
    const log = (id: string, cwd: string) =>
      writeJsonl(join(env.claudeHome, "projects", encodeClaudeProjectPath(cwd), `${id}.jsonl`), [claude.user(cwd, "Use API_KEY=abc123def for the importer.", { sessionId: id })]);
    log("s1", repo);
    log("gone", "/no/such/folder");

    const { sessions } = (await (await request("/api/sessions")).json()) as { sessions: Record<string, unknown>[] };
    expect(sessions.map((session) => session.id).sort()).toEqual(["gone", "s1"]);
    expect(sessions[0]).not.toHaveProperty("path");
    expect(JSON.stringify(sessions)).not.toContain("abc123def");

    const post = (body: unknown, headers: Record<string, string> = {}) =>
      request("/api/handoffs", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const created = await post({ source: "claude", sessionId: "s1", includeTranscript: false });
    expect(created.status).toBe(201);
    const { handoff, markdown } = (await created.json()) as { handoff: { id: string; source: string }; markdown: string };
    expect(handoff.source).toBe("claude");
    expect(markdown).toContain("API_KEY=[redacted]");
    expect(markdown).not.toContain("Recent transcript");
    expect((await request(`/api/handoffs/${handoff.id}`)).status).toBe(200);

    expect((await post({ source: "claude", sessionId: "/etc/passwd" })).status).toBe(404);
    expect((await post({ source: "claude", sessionId: "gone" })).status).toBe(422);
    expect((await post({ source: "nope", sessionId: "s1" })).status).toBe(400);
    expect((await post({ source: "claude", sessionId: "s1" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("creates and deletes a pack", async () => {
    const created = await request("/api/context-packs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "From test", blocks: [] }) });
    const { pack } = (await created.json()) as { pack: { id: string; name: string } };
    expect(pack.name).toBe("From test");
    expect((await request(`/api/context-packs/${pack.id}`, { method: "DELETE" })).status).toBe(200);
  });
});
