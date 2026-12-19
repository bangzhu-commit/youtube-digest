const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const panel = readFileSync(require.resolve("../sidepanel.js"), "utf8");
const offer = { videoId: "cNn7L4-tmKs", tabId: 7, token: "mock-offer", seconds: 8130, credits: 272 };
const report = {
  provider: "native-fallback", hasKey: true,
  steps: [
    { state: "error", name: "YouTube", text: "没有字幕轨" },
    { state: "error", name: "Supadata", text: "未找到现成字幕" },
  ],
};
const missing = { success: false, error: "NO_TRANSCRIPT", report, offer };

function element() {
  return {
    children: [], dataset: {}, style: {}, open: false, hidden: true,
    addEventListener(event, handler) { this[event] = handler; },
    replaceChildren() { this.children = []; },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.append(node); },
    showModal() { this.open = true; },
    close() { this.open = false; },
  };
}

function mount(responses, cache = {}) {
  const calls = [];
  const dom = {};
  const listeners = { addListener() {} };
  const timers = [];
  const context = vm.createContext({
    console, URL, setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout(id) { if (id) delete timers[id - 1]; },
    clearInterval() {}, setInterval() {}, window: { close() {} },
    document: {
      addEventListener() {}, querySelectorAll: () => [], querySelector: () => null,
      getElementById: id => dom[id] ??= element(), createElement: element,
    },
    chrome: {
      runtime: {
        onMessage: listeners, getManifest: () => ({ version: "1.7.0" }),
        sendMessage: async message => { calls.push({ ...message }); return responses.shift(); },
      },
      windows: { getCurrent: async () => ({ id: 1 }) },
      tabs: { onActivated: listeners, onUpdated: listeners },
      storage: { local: {
        get: async key => key === null ? cache : { [key]: cache[key] },
        set: async values => Object.assign(cache, values),
      } },
    },
  });
  const run = code => vm.runInContext(code, context);
  run(panel);
  run(`
    currentVideoId = "cNn7L4-tmKs";
    currentVideoTitle = "Orca";
    youtubeTabId = 7;
    currentTranscriptMode = "original";
    renderTranscript = restorePendingTranscriptViewState = loadNotes = setupExplainFeature = () => {};
    setupChargeDialog();
  `);
  const start = () => run("startDigest(currentVideoId, 'https://www.youtube.com/watch?v=' + currentVideoId)");
  return { start, calls, dom, run, timers, cache };
}

test("caption steps explain both failures and reviewing or declining the price makes no additional request", async () => {
  const { start, dom, calls, cache } = mount([missing]);
  await start();
  await start();
  assert.equal(dom.captionTrace.open, true);
  assert.match(dom.captionVersion.textContent, /v1\.7\.0/);
  assert.match(dom.captionConfig.textContent, /Supadata.*已填密钥/);
  assert.deepEqual(dom.captionSteps.children.map(row => row.children.map(cell => cell.textContent)),
    [["YouTube", "没有字幕轨"], ["Supadata", "未找到现成字幕"]]);
  assert.match(dom.errorTitle.textContent, /现成字幕/);
  assert.equal(dom.reviewCharge.hidden, false);
  dom.reviewCharge.click();
  assert.match(dom.chargeVideo.textContent, /Orca.*cNn7L4-tmKs/);
  assert.match(dom.chargeEstimate.textContent, /135 分 30 秒.*272 积分/);
  dom.declineCharge.click();
  assert.equal(dom.chargeDialog.open, false);
  dom.confirmCharge.click();
  assert.deepEqual(calls.map(call => call.action), ["fetchTranscript"]);
  assert.deepEqual(cache, {});
});

test("navigation revokes an open transcription offer and ignores a late confirmation", async () => {
  const { start, dom, calls, run } = mount([missing]);
  await start();
  dom.reviewCharge.click();
  run('handleFrontTabUrl("https://www.youtube.com/watch?v=YnLL7GFh0eI")');
  assert.equal(dom.chargeDialog.open, false);
  dom.confirmCharge.click();
  dom.reviewCharge.click();
  assert.equal(dom.chargeDialog.open, false);
  assert.equal(calls.length, 1);
});

test("a late reply for the previous video cannot restore its offer", async () => {
  let reply;
  const response = new Promise(resolve => { reply = resolve; });
  const { start, calls, dom, run } = mount([response]);
  const pending = start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  run('handleFrontTabUrl("https://www.youtube.com/watch?v=YnLL7GFh0eI")');
  reply(missing);
  await pending;
  dom.reviewCharge.click();
  assert.equal(dom.chargeDialog.open, false);
  assert.equal(calls.length, 1);
});

test("one confirmation submits once, polls without a token and restores the source from cache", async () => {
  const result = { success: true, report, source: "supadata-generate",
    transcript: [{ text: "word", start: 0 }], transcriptText: "word" };
  const { dom, start, calls, timers, cache } = mount([missing, { pending: true, paid: true, report }, result]);
  await start();
  dom.reviewCharge.click();
  dom.confirmCharge.click();
  dom.confirmCharge.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.length, 1);
  await timers.shift()();
  assert.deepEqual(calls.map(call => call.action), ["fetchTranscript", "confirmTranscription", "pollTranscript"]);
  assert.deepEqual(calls[1], { videoId: offer.videoId, tabId: offer.tabId, action: "confirmTranscription", token: offer.token });
  assert.equal(calls[2].token, undefined);
  assert.match(dom.captionSummary.textContent, /Supadata 付费转录.*1 条/);
  assert.doesNotMatch(JSON.stringify(cache), /mock-offer/);
  const restored = mount([], cache);
  await restored.start();
  assert.deepEqual(restored.calls, []);
  assert.match(restored.dom.captionSummary.textContent, /缓存.*Supadata 付费转录/);
  assert.match(restored.dom.captionConfig.textContent, /没有发起字幕请求/);
  restored.run('showState("welcome")');
  assert.equal(restored.dom.captionTrace.hidden, true);
  await restored.start();
  assert.equal(restored.dom.captionTrace.hidden, false);
  assert.deepEqual(restored.calls, []);
});

test("credential failures hide transcription and explain the failing provider", async () => {
  const { start, dom } = mount([{ success: false, error: "INVALID_SUPADATA_KEY", report }]);
  await start();
  assert.match(dom.errorTitle.textContent, /Supadata 密钥验证失败/);
  assert.equal(dom.reviewCharge.hidden, true);
});
