(function () {
  "use strict";

  const { DEFAULT_SETTINGS, sanitizeSettings } = globalThis.HSF_SHARED;

  const els = {
    enabled: document.getElementById("enabled"),
    mode: document.getElementById("mode"),
    detector: document.getElementById("detector"),
    surprisedThreshold: document.getElementById("surprisedThreshold"),
    surprisedThresholdValue: document.getElementById("surprisedThresholdValue"),
    facePadding: document.getElementById("facePadding"),
    facePaddingValue: document.getElementById("facePaddingValue"),
    includeFearful: document.getElementById("includeFearful"),
    debug: document.getElementById("debug"),
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    statusMeta: document.getElementById("statusMeta"),
    clearCacheBtn: document.getElementById("clearCacheBtn"),
  };

  function applySettingsToForm(settings) {
    els.enabled.checked = settings.enabled;
    els.mode.value = settings.mode;
    els.detector.value = settings.detector;
    els.surprisedThreshold.value = String(settings.surprisedThreshold);
    els.surprisedThresholdValue.textContent = `${Math.round(settings.surprisedThreshold * 100)}%`;
    els.facePadding.value = String(settings.facePadding);
    els.facePaddingValue.textContent = `${Math.round(settings.facePadding * 100)}%`;
    els.includeFearful.checked = settings.includeFearful;
    els.debug.checked = settings.debug;
  }

  function readSettingsFromForm() {
    return sanitizeSettings({
      enabled: els.enabled.checked,
      mode: els.mode.value,
      detector: els.detector.value,
      surprisedThreshold: Number(els.surprisedThreshold.value),
      facePadding: Number(els.facePadding.value),
      includeFearful: els.includeFearful.checked,
      debug: els.debug.checked,
    });
  }

  async function saveSettings() {
    const next = readSettingsFromForm();
    els.surprisedThresholdValue.textContent = `${Math.round(next.surprisedThreshold * 100)}%`;
    els.facePaddingValue.textContent = `${Math.round(next.facePadding * 100)}%`;
    await browser.storage.local.set(next);
  }

  function renderStatus(status) {
    els.statusDot.className = "status-dot";

    if (!status || !status.ok) {
      els.statusDot.classList.add("err");
      els.statusText.textContent = "Background analyzer unavailable";
      els.statusMeta.textContent = "Reload the addon in about:debugging.";
      return;
    }

    if (!status.hasLibrary) {
      els.statusDot.classList.add("err");
      els.statusText.textContent = "face-api.js not installed";
      els.statusMeta.textContent =
        "Run ./scripts/download-assets.sh to download lib/face-api.js and models/, then reload.";
      return;
    }

    if (status.lastError) {
      els.statusDot.classList.add("warn");
      els.statusText.textContent = "Analyzer error";
      els.statusMeta.textContent = status.lastError;
      return;
    }

    const detectors = status.loadedDetectors.length ? status.loadedDetectors.join(", ") : "none yet";
    els.statusDot.classList.add(status.expressionLoaded ? "ok" : "warn");
    els.statusText.textContent = status.expressionLoaded ? "Models ready" : "Idle (loads on YouTube)";
    els.statusMeta.textContent = `Backend: ${status.backend || "pending"} · Detectors: ${detectors} · Cache: ${status.cacheSize}`;
  }

  async function refreshStatus() {
    try {
      const status = await browser.runtime.sendMessage({ type: "HSF_STATUS" });
      renderStatus(status);
    } catch {
      renderStatus(null);
    }
  }

  async function init() {
    const stored = await browser.storage.local.get(DEFAULT_SETTINGS);
    applySettingsToForm(sanitizeSettings(stored));

    for (const el of [
      els.enabled,
      els.mode,
      els.detector,
      els.surprisedThreshold,
      els.facePadding,
      els.includeFearful,
      els.debug,
    ]) {
      el.addEventListener("input", saveSettings);
      el.addEventListener("change", saveSettings);
    }

    els.clearCacheBtn.addEventListener("click", async () => {
      try {
        await browser.runtime.sendMessage({ type: "HSF_CLEAR_CACHE" });
      } finally {
        await refreshStatus();
      }
    });

    await refreshStatus();
  }

  init();
})();
