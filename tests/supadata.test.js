const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../supadata.js"), "utf8");
const url = "https://www.youtube.com/watch?v=cNn7L4-tmKs";
const secret = "fake-for-test";
const sample = {
  lang: "zh-Hans",
  content: [
    { text: " >> 你好 ", offset: 1250, duration: 2300 },
    { text: ">>", offset: 2300 },
    { text: "world", lang: "en", offset: 62000 },
    { text: "bad", offset: -1 },
    null,
  ],
};

// Each instance gets a private mock. The sandbox has no real network client.
function setup(status = 200, data = sample, fetchMock) {
  const calls = [];
  const sandbox = {
    URL, AbortController, setTimeout, clearTimeout,
    fetch: async (target, options) => {
      calls.push({ target: new URL(target), options });
      if (fetchMock) return fetchMock(options);
      return { status, json: async () => {
        if (data instanceof Error) throw data;
        return data;
      } };
    },
  };
  vm.runInNewContext(source, sandbox);
  return {
    calls,
    run: (extra = {}) => sandbox.YTD_SUPADATA.request({ url, apiKey: secret, mode: "native", ...extra }),
  };
}

test("native and generation use explicit, separate request modes and a fixed origin", async () => {
  for (const mode of ["native", "generate"]) {
    const api = setup();
    const result = await api.run({ mode });
    assert.equal(api.calls.length, 1);
    const { target, options } = api.calls[0];
    assert.equal(target.origin + target.pathname, "https://api.supadata.ai/v1/transcript");
    assert.equal(target.searchParams.get("url"), url);
    assert.equal(target.searchParams.get("text"), "false");
    assert.equal(target.searchParams.get("mode"), mode);
    assert.equal(target.searchParams.get("lang"), mode === "native" ? "zh" : null);
    assert.equal(target.href.includes(secret), false);
    assert.equal(options.headers["x-api-key"], secret);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.equal(result.success, true);
    assert.equal(result.source, "supadata-" + mode);
    assert.equal(result.transcript.length, 2);
    assert.equal(result.transcript[0].start, 1);
    assert.equal(result.transcript[0].duration, 2);
    assert.equal(result.transcript[0].language, "zh-Hans");
    assert.equal(result.transcript[1].language, "en");
    assert.equal(result.transcriptText, "你好 world");
    assert.equal(result.transcriptTextTimestamped, "[0:01] 你好\n[1:02] world");
  }
});

test("rejects auto, missing mode, blank key, non-canonical URLs and invalid job IDs before fetch", async () => {
  const api = setup();
  for (const extra of [
    { mode: undefined }, { mode: "auto" }, { mode: "manual" }, { apiKey: "  " },
    { url: "https://example.org/clip" }, { url: url + "&t=123" },
    ...["", null, false, "../transcript", "a?url=video"].map(jobId => ({ mode: "generate", jobId })),
  ]) {
    assert.equal((await api.run(extra)).success, false);
  }
  assert.equal(api.calls.length, 0);
});

test("a submission never polls by itself, a poll never submits or replaces its ID", async () => {
  const jobId = "test-123_456";
  const start = setup(202, { jobId });
  const pending = await start.run({ mode: "generate" });
  assert.equal(pending.pending, true);
  assert.equal(pending.jobId, jobId);
  assert.equal(start.calls.length, 1);
  assert.equal((await setup(200, { jobId }).run()).pending, true);
  for (const status of ["queued", "active", "completed"]) {
    const api = setup(200, status === "completed" ? { ...sample, status } : { status, jobId: "other" });
    const result = await api.run({ jobId, mode: "generate" });
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].target.href, "https://api.supadata.ai/v1/transcript/" + jobId);
    if (status === "completed") {
      assert.equal(result.source, "supadata-generate");
      assert.equal(result.transcriptText, "你好 world");
    } else {
      assert.equal(result.pending, true);
      assert.equal(result.jobId, jobId);
    }
  }
});

test("only established missing native subtitles offer a paid transcription", async () => {
  const cases = [
    [206, {}, "NO_TRANSCRIPT", true],
    [206, new Error("not JSON"), "NO_TRANSCRIPT", true],
    [200, { error: "transcript-unavailable" }, "NO_TRANSCRIPT", true],
    [200, { status: "failed", error: { code: "transcript-unavailable" } }, "NO_TRANSCRIPT", true],
    [206, {}, "TRANSCRIPTION_FAILED", true, { mode: "generate" }],
    [200, { content: [] }, "EMPTY_TRANSCRIPT", false],
    [200, { status: "completed", content: [{ text: " >> " }] }, "EMPTY_TRANSCRIPT", false, { jobId: "id" }],
    [200, { status: "failed", error: { message: secret } }, "JOB_FAILED", true, { jobId: "id" }],
    [200, new Error(secret), "INVALID_SUPADATA_RESPONSE", false],
    [202, {}, "INVALID_SUPADATA_RESPONSE", false],
    [202, { jobId: "../" }, "INVALID_SUPADATA_RESPONSE", false],
    [400, { error: "invalid-request", message: secret }, "SUPADATA_ERROR", true],
    [401, new Error(secret), "INVALID_SUPADATA_KEY", true],
    [402, { error: "upgrade-required" }, "PLAN_REQUIRED", true],
    [402, { error: "payment-failed" }, "PAYMENT_FAILED", true],
    [403, {}, "FORBIDDEN", true],
    [404, { error: "transcript-unavailable" }, "RESOURCE_NOT_FOUND", true],
    [404, {}, "JOB_NOT_FOUND", true, { jobId: "id" }],
    [429, { error: "limit-exceeded", message: secret }, "RATE_LIMITED", true],
    [429, { error: "limit-exceeded", upgradeUrl: secret }, "QUOTA_EXCEEDED", true],
    [503, { error: "transcript-unavailable" }, "SUPADATA_SERVER_ERROR", false],
  ];
  for (const [status, data, error, terminal, extra] of cases) {
    const api = setup(status, data);
    const result = await api.run(extra);
    assert.equal(api.calls.length, 1);
    assert.equal(result.success, false);
    assert.equal(result.error, error);
    assert.equal(result.terminal, terminal);
    assert.equal(result.httpStatus, status);
    assert.match(result.message, /[\u4e00-\u9fff]/);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});

test("unconfirmed network and timeout outcomes remain uncertain with no automatic resubmission", async () => {
  for (const name of ["AbortError", "TimeoutError", "TypeError"]) {
    const api = setup(0, null, async ({ signal }) => {
      assert.ok(signal instanceof AbortSignal);
      throw Object.assign(new Error(secret), { name });
    });
    const result = await api.run({ mode: "generate" });
    assert.equal(api.calls.length, 1);
    assert.equal(result.error, name === "TypeError" ? "SUPADATA_NETWORK" : "SUPADATA_TIMEOUT");
    assert.equal(result.httpStatus, 0);
    assert.equal(result.terminal, false);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});
