const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const videoId = "cNn7L4-tmKs";
const target = "https://www.youtube.com/watch?v=" + videoId;
const panel = { id: "test", url: "chrome-extension://test/sidepanel.html" };
const absent = { success: false, nativeDetails: { pageAvailable: true, pageTracks: 0, players: 3, playerResponses: 3, panel: "missing" } };
const missing = { status: 206, body: { error: "transcript-unavailable" } };
const ready = { status: 200, body: { content: [{ text: "正文", offset: 1200, duration: 2000 }] } };
const queued = { status: 202, body: { jobId: "job-123" } };
const store = state => ({
  setAccessLevel: async () => {},
  get: async key => structuredClone({ [key]: state[key] }),
  set: async data => Object.assign(state, structuredClone(data)),
  remove: async key => { delete state[key]; },
});

function extension({ replies = [], local = {}, session = {}, config = {}, direct = absent } = {}) {
  local.ytd_settings ??= { transcriptProvider: "native", supadataApiKey: "mock-secret", ...config };
  const tab = { active: true, url: target + "&list=not-shared&t=80" };
  const player = { videoId, duration: 8130, live: false };
  const calls = [], progress = [], listeners = { addListener() {} };
  let listener, nativeReads = 0;
  const chrome = {
    storage: { local: store(local), session: store(session) },
    sidePanel: { setPanelBehavior() {} }, action: { onClicked: listeners },
    runtime: {
      id: "test", onInstalled: listeners, getURL: file => "chrome-extension://test/" + file,
      onMessage: { addListener: fn => { listener = fn; } },
      sendMessage: async data => progress.push(structuredClone(data)),
    },
    tabs: { onActivated: listeners, onUpdated: listeners, get: async () => tab },
    scripting: { executeScript: async ({ func }) => {
      if (func.name !== "readNativeTranscript") return [{ result: player }];
      nativeReads++;
      return [{ result: typeof direct === "function" ? await direct(tab) : direct }];
    } },
  };
  const sandbox = vm.createContext({
    URL, chrome, console, crypto: webcrypto, setTimeout, clearTimeout, AbortController, TextEncoder, TextDecoder,
    importScripts: file => vm.runInContext(fs.readFileSync(require.resolve("../" + file), "utf8"), sandbox),
    fetch: async url => {
      const dest = new URL(url);
      calls.push(dest);
      const reply = replies.shift();
      if (!reply || reply instanceof Error) throw new TypeError("mock network failure");
      return { status: reply.status, json: async () => reply.body };
    },
  });
  sandbox.importScripts("background.js");
  const send = (action = "fetchTranscript", extra = {}, sender = panel) =>
    new Promise(resolve => listener({ action, tabId: 2, videoId, ...extra }, sender, resolve));
  const confirm = token => send("confirmTranscription", { token });
  return { send, confirm, tab, player, local, session, calls, progress, nativeReads: () => nativeReads };
}

test("an old key-bearing configuration tries YouTube first, then only existing captions", async () => {
  const app = extension({ replies: [ready] });
  const result = await app.send();
  assert.equal(app.nativeReads(), 1);
  assert.equal(result.source, "supadata-native");
  assert.equal(result.transcript[0].text, "正文");
  assert.equal(app.calls[0].searchParams.get("url"), target);
  assert.equal(app.calls[0].searchParams.get("mode"), "native");
  assert.equal(app.calls.length, 1);
  assert.equal(app.progress.length, 1);
  assert.match(JSON.stringify(result.report), /列出 0 条字幕轨.*未找到文字记录入口.*已获取 1 条字幕/);
  assert.doesNotMatch(JSON.stringify([result, app.progress]), /mock-secret|not-shared/);
});

test("valid YouTube captions bypass the remote provider, even with a saved key", async () => {
  const app = extension({ direct: { success: true, transcript: [{ text: "原文" }], source: "youtube-transcript", offer: { token: "fake" } } });
  const result = await app.send();
  assert.equal(result.source, "youtube-transcript");
  assert.equal(result.offer, undefined);
  assert.equal(app.calls.length, 0);
});

test("missing key, explicit opt-out, live broadcasts and navigation cannot cause a charge", async () => {
  for (const [params, code] of [
    [{ config: { supadataApiKey: " " } }, "NO_SUPADATA_KEY"],
    [{ config: { transcriptPolicyVersion: 2 } }, "NATIVE_ONLY"],
    [{ direct: { nativeDetails: { live: true } } }, "LIVE"],
    [{ direct: tab => { tab.url = "https://www.youtube.com/watch?v=YnLL7GFh0eI"; return absent; } }, "VIDEO_CHANGED"],
  ]) {
    const app = extension(params);
    assert.equal((await app.send()).error, code);
    assert.equal(app.calls.length, 0);
  }
});

test("the panel alone can request captions and no caller can choose generate as a lookup mode", async () => {
  const app = extension({ replies: [ready] });
  for (const action of ["fetchTranscript", "confirmTranscription", "pollTranscript"]) {
    for (const url of [target, "chrome-extension://test/options.html"]) {
      assert.equal((await app.send(action, {}, { id: "test", url })).error, "PANEL_ONLY");
    }
  }
  assert.equal((await app.send("pollTranscript")).error, "JOB_CLOSED");
  assert.equal((await app.confirm("invented")).error, "OFFER_EXPIRED");
  assert.equal(app.calls.length, 0);
  await app.send("fetchTranscript", { mode: "generate", confirmed: true });
  assert.equal(app.calls[0].searchParams.get("mode"), "native");
});

test("only definitive missing captions yield a quote, never credentials, quota or parsing errors", async () => {
  for (const status of [200, 401, 402, 403, 404, 429, 503]) {
    const app = extension({ replies: [{ status, body: { message: "mock-secret" } }] });
    const result = await app.send();
    assert.equal(result.offer, undefined);
    assert.doesNotMatch(JSON.stringify(result), /mock-secret/);
    assert.match(JSON.stringify(result.report), new RegExp("HTTP " + status));
  }
  const unknown = extension({ replies: [missing] });
  unknown.player.duration = 0;
  assert.equal((await unknown.send()).offer, undefined);
});

test("the quote is bound to the tab, video, duration, settings and expiration", async () => {
  for (const change of ["tab", "video", "duration", "expired", "optOut", "live"]) {
    const app = extension({ replies: [missing] });
    const result = await app.send();
    assert.equal(result.offer.credits, 272);
    if (change === "video") app.tab.url = "https://www.youtube.com/watch?v=YnLL7GFh0eI";
    if (change === "duration") app.player.duration += 200;
    if (change === "live") app.player.live = true;
    if (change === "expired") app.session["ytd_offer_" + videoId].expires = 0;
    if (change === "optOut") app.local.ytd_settings.transcriptPolicyVersion = 2;
    const second = await app.send("confirmTranscription", { token: result.offer.token, tabId: change === "tab" ? 3 : 2 });
    assert.equal(second.success, false);
    assert.equal(app.calls.length, 1);
  }
});

test("concurrent requests and repeated confirmation cannot submit twice, completed jobs are cached", async () => {
  const app = extension({ replies: [missing, queued] });
  const [a, b] = await Promise.all([app.send(), app.send()]);
  assert.equal(a.offer.token, b.offer.token);
  assert.equal(app.calls.length, 1);
  const confirmations = await Promise.all([app.confirm(a.offer.token), app.confirm(b.offer.token)]);
  assert.ok(confirmations.every(item => item.pending));
  assert.equal((await app.confirm(a.offer.token)).error, "OFFER_EXPIRED");
  assert.deepEqual(app.calls.map(url => url.searchParams.get("mode")), ["native", "generate"]);
  const next = extension({ local: app.local, session: app.session,
    replies: [{ status: 200, body: { status: "active" } }, { ...ready, body: { ...ready.body, status: "completed" } }] });
  assert.equal((await next.send()).pending, true);
  assert.equal((await next.send("pollTranscript")).source, "supadata-generate");
  assert.equal(next.nativeReads(), 0);
  assert.ok(next.calls.every(url => url.pathname === "/v1/transcript/job-123" && !url.search));
  assert.equal(next.local["digest_" + videoId].transcript[0].text, "正文");
  assert.equal(next.local["ytd_job_" + videoId], undefined);
  assert.equal((await next.send("pollTranscript")).error, "JOB_CLOSED");
  assert.equal(next.calls.length, 2);
});

test("lost submission, failed poll and native async jobs do not trigger another purchase", async () => {
  const lost = extension({ replies: [missing, new Error()] });
  const quote = await lost.send();
  assert.equal((await lost.confirm(quote.offer.token)).error, "SUPADATA_NETWORK");
  assert.equal((await lost.send()).error, "UNKNOWN_SUBMISSION");
  assert.equal(lost.calls.length, 2);
  const app = extension({ replies: [queued, new Error(), ready] });
  assert.equal((await app.send()).pending, true);
  assert.equal((await app.send("pollTranscript")).resume, true);
  assert.equal((await app.send("pollTranscript")).source, "supadata-native");
  assert.deepEqual(app.calls.map(url => url.searchParams.get("mode")), ["native", null, null]);
});
