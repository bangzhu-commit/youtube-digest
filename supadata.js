// One request at a time. The service worker owns consent, deduplication and
// job persistence. Omitting Supadata's mode would allow automatic billing.
var YTD_SUPADATA = (() => {
  const endpoint = "https://api.supadata.ai/v1/transcript";
  const failure = (error, message, httpStatus = 0, terminal = true) => ({
    success: false, error, message, httpStatus, terminal,
  });

  function serviceFailure(status, data, mode, polling) {
    const detail = typeof data?.error === "object" && data.error ? data.error : data;
    const code = typeof data?.error === "string" ? data.error : detail?.code;
    // Allowlisted messages only. Server errors can contain request data.
    switch (status) {
      case 401:
        return failure("INVALID_SUPADATA_KEY", "Supadata 未通过身份验证。请在设置中检查密钥是否有效。", status);
      case 402:
        return code === "payment-failed"
          ? failure("PAYMENT_FAILED", "Supadata 扣款失败。请在控制台检查账单状态。", status)
          : failure("PLAN_REQUIRED", "Supadata 套餐或付款受限。请在控制台检查套餐与账单。", status);
      case 403:
        return failure("FORBIDDEN", "Supadata 拒绝访问。请检查视频可见性和账户权限。", status);
      case 404:
        return polling
          ? failure("JOB_NOT_FOUND", "Supadata 找不到这次任务，结果可能已过期。请先核对用量。", status)
          : failure("RESOURCE_NOT_FOUND", "Supadata 找不到视频或请求资源。请检查链接和视频可见性。", status);
      case 408:
        return failure("SUPADATA_TIMEOUT", "Supadata 请求超时。请先核对任务和用量。", status, false);
      case 429: {
        const quota = detail?.upgradeUrl || data?.upgradeUrl ||
          /credits? (?:exhausted|used up)|out of credits|quota (?:exceeded|exhausted)|insufficient credits/i.test(
            typeof detail?.message === "string" ? detail.message : "",
          );
        return quota
          ? failure("QUOTA_EXCEEDED", "Supadata 额度已用尽。请检查剩余积分和重置日期。", status)
          : failure("RATE_LIMITED", "Supadata 限流或额度不足。请稍后再试，若仍失败请检查剩余积分。", status);
      }
    }
    if (status >= 500) {
      return failure("SUPADATA_SERVER_ERROR", "Supadata 或上游服务暂时异常。请稍后查看任务状态。", status, false);
    }
    if (status === 206 || code === "transcript-unavailable") {
      return mode === "native"
        ? failure("NO_TRANSCRIPT", "Supadata 也未找到现成字幕。直播回放可稍后再查。", status)
        : failure("TRANSCRIPTION_FAILED", "Supadata 未能生成转录。请先在控制台核对任务和用量。", status);
    }
    if (data?.status === "failed") {
      return failure("JOB_FAILED", "Supadata 转录任务失败。请在控制台查看任务详情和用量。", status);
    }
    return failure("SUPADATA_ERROR", "Supadata 未能处理请求。请检查视频链接和账户状态。", status, status >= 400 && status < 500);
  }

  function parseTranscript(data, mode, httpStatus) {
    const language = (value) => typeof value === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(value) ? value : null;
    const lang = language(data.lang);
    const transcript = [];
    for (const chunk of Array.isArray(data.content) ? data.content : []) {
      if (typeof chunk?.text !== "string") continue;
      const text = chunk.text.replace(/>> ?/g, "").trim();
      if (!text) continue;
      const offset = chunk.offset ?? 0;
      if (!Number.isFinite(offset) || offset < 0) continue;
      transcript.push({
        text,
        start: Math.floor(offset / 1000),
        duration: Number.isFinite(chunk.duration) && chunk.duration >= 0 ? Math.floor(chunk.duration / 1000) : 0,
        language: language(chunk.lang) || lang,
      });
    }
    if (!transcript.length) {
      return failure("EMPTY_TRANSCRIPT", "Supadata 响应中没有可读的字幕段。请检查任务结果，避免重复提交。", httpStatus, false);
    }
    return {
      success: true, transcript, language: lang, source: "supadata-" + mode, httpStatus,
      transcriptText: transcript.map(row => row.text).join(" "),
      transcriptTextTimestamped: transcript.map(({ start, text }) =>
        "[" + Math.floor(start / 60) + ":" + String(start % 60).padStart(2, "0") + "] " + text
      ).join("\n"),
    };
  }

  function validJobId(value) {
    return typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value);
  }

  async function request({ url, apiKey, mode, jobId } = {}) {
    if (mode !== "native" && mode !== "generate") {
      return failure("INVALID_MODE", "请明确选择获取现成字幕或确认付费转录。");
    }
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      return failure("NO_SUPADATA_KEY", "请在设置中填写并保存 Supadata 密钥。");
    }
    // Invalid polling input must never turn into another billable submission.
    const polling = jobId !== undefined;
    if (polling && !validJobId(jobId)) {
      return failure("INVALID_JOB_ID", "无法识别 Supadata 任务编号。请在控制台查看任务状态。", 0, false);
    }
    const target = new URL(endpoint);
    if (polling) {
      target.pathname += "/" + jobId;
    } else {
      if (typeof url !== "string" || !/^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]{6,20}$/.test(url)) {
        return failure("INVALID_VIDEO_URL", "请重新打开对应的 YouTube 视频。");
      }
      target.searchParams.set("url", url);
      target.searchParams.set("text", "false");
      target.searchParams.set("mode", mode);
      if (mode === "native") target.searchParams.set("lang", "zh");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), !polling && mode === "generate" ? 120000 : 25000);
    let status = 0;
    try {
      const response = await fetch(target.href, {
        method: "GET", headers: { "x-api-key": apiKey.trim() },
        signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
      });
      status = response.status;
      let data;
      try {
        data = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
        // HTTP errors and 206 remain meaningful even with a non-JSON body.
      }
      if (status === 206 || status < 200 || status >= 300 || data?.status === "failed" || data?.error) {
        return serviceFailure(status, data, mode, polling);
      }
      if (status === 202 || data?.status === "queued" || data?.status === "active" ||
          (data?.jobId && data.status !== "completed" && !data.content)) {
        const id = polling ? jobId : data?.jobId;
        if (validJobId(id)) return { success: false, pending: true, jobId: id, httpStatus: status };
      } else if (data && typeof data === "object" && !Array.isArray(data) &&
                 (!data.status || data.status === "completed")) {
        return parseTranscript(data, mode, status);
      }
      return failure("INVALID_SUPADATA_RESPONSE", "Supadata 返回的结果无法识别。请先核对任务和用量。", status, false);
    } catch (error) {
      if (controller.signal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError") {
        return failure("SUPADATA_TIMEOUT", "Supadata 请求超时。请先核对任务和用量。", status, false);
      }
      return failure("SUPADATA_NETWORK", "无法连接 Supadata。请检查网络并先核对任务状态。", status, false);
    } finally {
      clearTimeout(timeout);
    }
  }

  return { request };
})();

if (typeof module !== "undefined" && module.exports) module.exports = YTD_SUPADATA;
