(function (root) {
  "use strict";

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    mode: "hide-face", // "hide-face" | "blur-face" | "hide-video"
    detector: "tiny", // "tiny" | "ssd"
    surprisedThreshold: 0.55,
    includeFearful: true,
    facePadding: 0.15,
    debug: false,
  });

  const ALLOWED_MODES = new Set(["hide-face", "blur-face", "hide-video"]);
  const ALLOWED_DETECTORS = new Set(["tiny", "ssd"]);

  function sanitizeSettings(raw) {
    const input = raw && typeof raw === "object" ? raw : {};
    const surprisedThreshold = Number(input.surprisedThreshold);
    const facePadding = Number(input.facePadding);

    return {
      enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_SETTINGS.enabled,
      mode: ALLOWED_MODES.has(input.mode) ? input.mode : DEFAULT_SETTINGS.mode,
      detector: ALLOWED_DETECTORS.has(input.detector) ? input.detector : DEFAULT_SETTINGS.detector,
      surprisedThreshold: Number.isFinite(surprisedThreshold)
        ? Math.min(0.95, Math.max(0.1, surprisedThreshold))
        : DEFAULT_SETTINGS.surprisedThreshold,
      includeFearful:
        typeof input.includeFearful === "boolean"
          ? input.includeFearful
          : DEFAULT_SETTINGS.includeFearful,
      facePadding: Number.isFinite(facePadding)
        ? Math.min(0.4, Math.max(0, facePadding))
        : DEFAULT_SETTINGS.facePadding,
      debug: typeof input.debug === "boolean" ? input.debug : DEFAULT_SETTINGS.debug,
    };
  }

  function computeShockScore(expressions, includeFearful) {
    const surprised = Number(expressions && expressions.surprised) || 0;
    if (!includeFearful) {
      return Math.min(1, Math.max(0, surprised));
    }
    const fearful = Number(expressions && expressions.fearful) || 0;
    return Math.min(1, Math.max(0, surprised + 0.5 * fearful));
  }

  root.HSF_SHARED = Object.freeze({
    DEFAULT_SETTINGS,
    sanitizeSettings,
    computeShockScore,
  });
})(globalThis);
