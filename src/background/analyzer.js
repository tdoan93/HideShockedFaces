(function () {
  "use strict";

  const ALLOWED_HOSTS = new Set(["i.ytimg.com", "yt3.ggpht.com"]);
  const MAX_CACHE_ENTRIES = 600;
  const MAX_CONCURRENT = 2;

  const { DEFAULT_SETTINGS, sanitizeSettings } = globalThis.HSF_SHARED;

  const state = {
    backend: null,
    expressionLoaded: false,
    loadedDetectors: new Set(),
    lastError: null,
    initializing: null,
    activeCount: 0,
    queue: [],
    inFlight: new Map(),
    cache: new Map(), // key: `${detector}|${url}` -> result object
  };

  function hasFaceApiLibrary() {
    return typeof globalThis.faceapi !== "undefined" && Boolean(globalThis.faceapi.nets);
  }

  function isAllowedThumbnailUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:") return false;
      return ALLOWED_HOSTS.has(parsed.hostname);
    } catch {
      return false;
    }
  }

  function setCache(key, value) {
    if (state.cache.has(key)) {
      state.cache.delete(key);
    }
    state.cache.set(key, value);
    if (state.cache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = state.cache.keys().next().value;
      state.cache.delete(oldestKey);
    }
  }

  function getCache(key) {
    if (!state.cache.has(key)) return null;
    const value = state.cache.get(key);
    // Refresh recency for simple LRU eviction.
    state.cache.delete(key);
    state.cache.set(key, value);
    return value;
  }

  async function initBackend() {
    if (state.backend) return state.backend;

    const tf = globalThis.faceapi.tf;
    if (!tf || typeof tf.setBackend !== "function") {
      state.backend = "default";
      return state.backend;
    }

    for (const candidate of ["webgl", "cpu"]) {
      try {
        await tf.setBackend(candidate);
        await tf.ready();
        state.backend = tf.getBackend ? tf.getBackend() : candidate;
        return state.backend;
      } catch (err) {
        console.warn(`[HideShockedFaces] Backend "${candidate}" unavailable:`, err);
      }
    }

    state.backend = "unknown";
    return state.backend;
  }

  function concatArrayBuffers(buffers) {
    if (buffers.length === 1) return buffers[0];
    let totalBytes = 0;
    for (const buf of buffers) totalBytes += buf.byteLength;
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const buf of buffers) {
      merged.set(new Uint8Array(buf), offset);
      offset += buf.byteLength;
    }
    return merged.buffer;
  }

  /**
   * Loads model manifests and .bin shards directly via browser.runtime.getURL + tf.io.decodeWeights.
   * This avoids @vladmandic/face-api's internal URI parser stripping one slash from moz-extension://
   * URLs (which only preserves http:// and https://), causing Firefox to abort the fetch.
   */
  async function loadNetFromExtension(net, modelName) {
    const manifestUrl = browser.runtime.getURL(`models/${modelName}-weights_manifest.json`);
    const manifestRes = await fetch(manifestUrl);
    if (!manifestRes.ok) {
      throw new Error(`Failed to fetch ${manifestUrl} (${manifestRes.status})`);
    }
    const manifest = await manifestRes.json();

    const weightMap = {};
    for (const group of manifest) {
      const buffers = await Promise.all(
        group.paths.map(async (relPath) => {
          const binUrl = browser.runtime.getURL(`models/${relPath}`);
          const binRes = await fetch(binUrl);
          if (!binRes.ok) {
            throw new Error(`Failed to fetch ${binUrl} (${binRes.status})`);
          }
          return binRes.arrayBuffer();
        })
      );
      const decoded = globalThis.faceapi.tf.io.decodeWeights(
        concatArrayBuffers(buffers),
        group.weights
      );
      Object.assign(weightMap, decoded);
    }

    net.loadFromWeightMap(weightMap);
  }

  async function ensureModelsLoaded(detector) {
    if (!hasFaceApiLibrary()) {
      const message =
        "lib/face-api.js is not installed. Run ./scripts/download-assets.sh and reload the addon.";
      state.lastError = message;
      throw new Error(message);
    }

    const needExpression = !state.expressionLoaded;
    const needDetector = !state.loadedDetectors.has(detector);
    if (!needExpression && !needDetector) return;

    // Serialize model loading so concurrent requests don't load the same weights twice.
    if (state.initializing) {
      await state.initializing;
      return ensureModelsLoaded(detector);
    }

    state.initializing = (async () => {
      await initBackend();

      const tasks = [];
      if (!state.expressionLoaded) {
        tasks.push(
          loadNetFromExtension(
            globalThis.faceapi.nets.faceExpressionNet,
            "face_expression_model"
          ).then(() => {
            state.expressionLoaded = true;
          })
        );
      }

      if (!state.loadedDetectors.has(detector)) {
        const net =
          detector === "ssd"
            ? globalThis.faceapi.nets.ssdMobilenetv1
            : globalThis.faceapi.nets.tinyFaceDetector;
        const modelName = detector === "ssd" ? "ssd_mobilenetv1_model" : "tiny_face_detector_model";

        tasks.push(
          loadNetFromExtension(net, modelName).then(() => {
            state.loadedDetectors.add(detector);
          })
        );
      }

      await Promise.all(tasks);
      state.lastError = null;
    })();

    try {
      await state.initializing;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state.lastError = `Model load failed: ${message}`;
      console.error("[HideShockedFaces] Model load failed:", err);
      throw err;
    } finally {
      state.initializing = null;
    }
  }

  function buildDetectorOptions(detector) {
    if (detector === "ssd") {
      return new globalThis.faceapi.SsdMobilenetv1Options({
        minConfidence: 0.45,
        maxResults: 10,
      });
    }
    return new globalThis.faceapi.TinyFaceDetectorOptions({
      inputSize: 320,
      scoreThreshold: 0.4,
    });
  }

  function pumpQueue() {
    while (state.activeCount < MAX_CONCURRENT && state.queue.length > 0) {
      const task = state.queue.shift();
      state.activeCount += 1;
      task
        .run()
        .then(task.resolve, task.reject)
        .finally(() => {
          state.activeCount -= 1;
          pumpQueue();
        });
    }
  }

  function enqueue(run) {
    return new Promise((resolve, reject) => {
      state.queue.push({ run, resolve, reject });
      pumpQueue();
    });
  }

  async function runInference(url, detector) {
    await ensureModelsLoaded(detector);

    const response = await fetch(url, { credentials: "omit", cache: "force-cache" });
    if (!response.ok) {
      throw new Error(`Thumbnail fetch failed (${response.status})`);
    }

    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;

    try {
      const ctx = canvas.getContext("2d", { willReadFrequently: false });
      ctx.drawImage(bitmap, 0, 0);

      // Skip tiny/placeholder images (e.g., 120x90 grey YouTube missing thumbnails).
      if (canvas.width < 120 || canvas.height < 68) {
        return {
          ok: true,
          detector,
          width: canvas.width,
          height: canvas.height,
          faces: [],
        };
      }

      const options = buildDetectorOptions(detector);
      const detections = await globalThis.faceapi
        .detectAllFaces(canvas, options)
        .withFaceExpressions();

      const faces = detections.map((det) => {
        const box = det.detection.box;
        const expressions = {};
        if (det.expressions) {
          for (const [label, value] of Object.entries(det.expressions)) {
            if (typeof value === "number") {
              expressions[label] = value;
            }
          }
        }
        return {
          box: {
            x: box.x / canvas.width,
            y: box.y / canvas.height,
            width: box.width / canvas.width,
            height: box.height / canvas.height,
          },
          score: det.detection.score,
          expressions,
        };
      });

      return {
        ok: true,
        detector,
        width: canvas.width,
        height: canvas.height,
        faces,
      };
    } finally {
      bitmap.close();
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async function getActiveDetector(overrideDetector) {
    if (overrideDetector === "tiny" || overrideDetector === "ssd") {
      return overrideDetector;
    }
    const stored = await browser.storage.local.get(DEFAULT_SETTINGS);
    return sanitizeSettings(stored).detector;
  }

  async function handleAnalyze(message) {
    const url = typeof message.url === "string" ? message.url : "";
    if (!isAllowedThumbnailUrl(url)) {
      return { ok: false, error: "Disallowed or invalid thumbnail URL" };
    }

    const detector = await getActiveDetector(message.detector);
    const cacheKey = `${detector}|${url}`;
    const cached = getCache(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }

    if (state.inFlight.has(cacheKey)) {
      const result = await state.inFlight.get(cacheKey);
      return { ...result, cached: true };
    }

    const promise = enqueue(() => runInference(url, detector))
      .then((result) => {
        setCache(cacheKey, result);
        return result;
      })
      .finally(() => {
        state.inFlight.delete(cacheKey);
      });

    state.inFlight.set(cacheKey, promise);
    const result = await promise;
    return { ...result, cached: false };
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return undefined;

    if (message.type === "HSF_ANALYZE") {
      return handleAnalyze(message).catch((err) => ({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }

    if (message.type === "HSF_STATUS") {
      return Promise.resolve({
        ok: true,
        hasLibrary: hasFaceApiLibrary(),
        expressionLoaded: state.expressionLoaded,
        loadedDetectors: Array.from(state.loadedDetectors),
        backend: state.backend,
        cacheSize: state.cache.size,
        queueLength: state.queue.length,
        lastError: state.lastError,
      });
    }

    if (message.type === "HSF_CLEAR_CACHE") {
      state.cache.clear();
      return Promise.resolve({ ok: true, cacheSize: 0 });
    }

    return undefined;
  });

  // Pre-populate defaults on first install without overwriting existing user preferences.
  browser.runtime.onInstalled.addListener(async () => {
    const existing = await browser.storage.local.get(null);
    const merged = sanitizeSettings({ ...DEFAULT_SETTINGS, ...existing });
    await browser.storage.local.set(merged);
  });
})();
