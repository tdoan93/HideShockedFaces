(function () {
  "use strict";

  const { DEFAULT_SETTINGS, sanitizeSettings, computeShockScore } = globalThis.HSF_SHARED;

  const CARD_SELECTOR = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-playlist-video-renderer",
    "ytd-playlist-panel-video-renderer",
    "ytd-reel-item-renderer",
    "yt-lockup-view-model",
    "ytm-shorts-lockup-view-model",
    "ytm-video-with-context-renderer",
    "ytm-compact-video-renderer",
  ].join(",");

  const THUMB_IMG_SELECTOR = [
    "ytd-thumbnail img",
    "yt-thumbnail-view-model img",
    "ytd-reel-item-renderer img",
    "ytm-shorts-lockup-view-model img",
    "a#thumbnail img",
    ".yt-lockup-view-model__content-image img",
    ".media-item-thumbnail-container img",
  ].join(",");

  const OVERLAY_CLASS = "hsf-overlay-layer";
  const HIDDEN_CARD_CLASS = "hsf-hidden-video";
  const RELATIVE_CONTAINER_CLASS = "hsf-relative-container";

  let settings = { ...DEFAULT_SETTINGS };
  let destroyed = false;

  // Map<HTMLImageElement, { url, detector, result, pendingKey, layer, resizeObserver, container, card }>
  const trackedImages = new Map();
  // Map<string, result> kept briefly in-page for instant re-renders when YouTube swaps DOM nodes
  const pageCache = new Map();
  const MAX_PAGE_CACHE = 400;

  let intersectionObserver = null;
  let domObserver = null;
  let scanTimer = null;

  function isThumbnailUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      const parsed = new URL(rawUrl, location.href);
      return parsed.protocol === "https:" && parsed.hostname === "i.ytimg.com";
    } catch {
      return false;
    }
  }

  function getImageUrl(img) {
    return img.currentSrc || img.getAttribute("src") || "";
  }

  function getCardElement(img) {
    return img.closest(CARD_SELECTOR);
  }

  function getContainerElement(img) {
    // Prefer the direct thumbnail wrapper so overlays align inside clipped thumbnail bounds.
    const wrapper =
      img.closest("ytd-thumbnail, yt-thumbnail-view-model, .media-item-thumbnail-container, a#thumbnail") ||
      img.parentElement;
    return wrapper;
  }

  function ensureOverlayLayer(entry) {
    if (entry.layer && entry.layer.isConnected && entry.layer.parentElement === entry.container) {
      return entry.layer;
    }

    const container = entry.container;
    if (!container) return null;

    if (getComputedStyle(container).position === "static") {
      container.classList.add(RELATIVE_CONTAINER_CLASS);
    }

    const existing = container.querySelector(`:scope > .${OVERLAY_CLASS}`);
    if (existing) {
      entry.layer = existing;
      return existing;
    }

    const layer = document.createElement("div");
    layer.className = OVERLAY_CLASS;
    layer.setAttribute("aria-hidden", "true");
    container.appendChild(layer);
    entry.layer = layer;
    return layer;
  }

  function clearEntryVisuals(entry) {
    if (entry.layer) {
      entry.layer.replaceChildren();
    }
    if (entry.card) {
      entry.card.classList.remove(HIDDEN_CARD_CLASS);
    }
  }

  /**
   * Computes where the natural image content actually renders inside the <img> box,
   * accounting for object-fit: cover / contain / fill.
   */
  function getRenderedImageRect(img, container) {
    const imgRect = img.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) return null;

    const natW = img.naturalWidth || imgRect.width;
    const natH = img.naturalHeight || imgRect.height;
    const natRatio = natW / natH;
    const boxRatio = imgRect.width / imgRect.height;
    const objectFit = getComputedStyle(img).objectFit || "fill";

    let drawW = imgRect.width;
    let drawH = imgRect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (objectFit === "cover") {
      if (natRatio > boxRatio) {
        drawH = imgRect.height;
        drawW = drawH * natRatio;
        offsetX = (imgRect.width - drawW) / 2;
      } else {
        drawW = imgRect.width;
        drawH = drawW / natRatio;
        offsetY = (imgRect.height - drawH) / 2;
      }
    } else if (objectFit === "contain") {
      if (natRatio > boxRatio) {
        drawW = imgRect.width;
        drawH = drawW / natRatio;
        offsetY = (imgRect.height - drawH) / 2;
      } else {
        drawH = imgRect.height;
        drawW = drawH * natRatio;
        offsetX = (imgRect.width - drawW) / 2;
      }
    }

    return {
      left: imgRect.left - containerRect.left + offsetX,
      top: imgRect.top - containerRect.top + offsetY,
      width: drawW,
      height: drawH,
      clipLeft: imgRect.left - containerRect.left,
      clipTop: imgRect.top - containerRect.top,
      clipWidth: imgRect.width,
      clipHeight: imgRect.height,
    };
  }

  function renderEntry(img, entry) {
    if (!img.isConnected) return;

    clearEntryVisuals(entry);

    if (!settings.enabled || !entry.result || !entry.result.ok) {
      return;
    }

    const faces = Array.isArray(entry.result.faces) ? entry.result.faces : [];
    if (faces.length === 0) return;

    const evaluated = faces.map((face) => {
      const shockScore = computeShockScore(face.expressions, settings.includeFearful);
      return {
        face,
        shockScore,
        isShocked: shockScore >= settings.surprisedThreshold,
      };
    });

    const hasShocked = evaluated.some((item) => item.isShocked);

    if (settings.mode === "hide-video" && hasShocked && !settings.debug) {
      if (entry.card) {
        entry.card.classList.add(HIDDEN_CARD_CLASS);
      }
      return;
    }

    if (settings.mode === "hide-video" && hasShocked && settings.debug && entry.card) {
      // In debug mode, keep the card visible so the user can inspect the scores that triggered it.
      entry.card.classList.remove(HIDDEN_CARD_CLASS);
    }

    if (!entry.container) return;
    const renderRect = getRenderedImageRect(img, entry.container);
    if (!renderRect) return;

    const shouldDrawOverlays =
      settings.debug || (hasShocked && (settings.mode === "hide-face" || settings.mode === "blur-face"));
    if (!shouldDrawOverlays) return;

    const layer = ensureOverlayLayer(entry);
    if (!layer) return;

    layer.style.left = `${renderRect.clipLeft}px`;
    layer.style.top = `${renderRect.clipTop}px`;
    layer.style.width = `${renderRect.clipWidth}px`;
    layer.style.height = `${renderRect.clipHeight}px`;

    const relLeft = renderRect.left - renderRect.clipLeft;
    const relTop = renderRect.top - renderRect.clipTop;

    for (const { face, shockScore, isShocked } of evaluated) {
      const box = face.box;
      if (!box) continue;

      const padX = box.width * settings.facePadding;
      const padY = box.height * settings.facePadding;

      const x = Math.max(0, box.x - padX);
      const y = Math.max(0, box.y - padY);
      const x2 = Math.min(1, box.x + box.width + padX);
      const y2 = Math.min(1, box.y + box.height + padY);

      const leftPx = relLeft + x * renderRect.width;
      const topPx = relTop + y * renderRect.height;
      const widthPx = (x2 - x) * renderRect.width;
      const heightPx = (y2 - y) * renderRect.height;

      if (isShocked && (settings.mode === "hide-face" || settings.mode === "blur-face")) {
        const mask = document.createElement("div");
        mask.className =
          settings.mode === "blur-face" ? "hsf-face-mask hsf-face-blur" : "hsf-face-mask hsf-face-cover";
        mask.style.left = `${leftPx}px`;
        mask.style.top = `${topPx}px`;
        mask.style.width = `${widthPx}px`;
        mask.style.height = `${heightPx}px`;
        layer.appendChild(mask);
      }

      if (settings.debug) {
        const debugBox = document.createElement("div");
        debugBox.className = isShocked ? "hsf-debug-box hsf-debug-shocked" : "hsf-debug-box hsf-debug-ok";
        debugBox.style.left = `${relLeft + box.x * renderRect.width}px`;
        debugBox.style.top = `${relTop + box.y * renderRect.height}px`;
        debugBox.style.width = `${box.width * renderRect.width}px`;
        debugBox.style.height = `${box.height * renderRect.height}px`;

        const label = document.createElement("span");
        label.className = "hsf-debug-label";
        const surprisedPct = Math.round(((face.expressions && face.expressions.surprised) || 0) * 100);
        const fearfulPct = Math.round(((face.expressions && face.expressions.fearful) || 0) * 100);
        const totalPct = Math.round(shockScore * 100);
        label.textContent = `S:${surprisedPct}% F:${fearfulPct}% (${totalPct}%)`;
        debugBox.appendChild(label);
        layer.appendChild(debugBox);
      }
    }
  }

  function setPageCache(key, result) {
    if (pageCache.has(key)) pageCache.delete(key);
    pageCache.set(key, result);
    if (pageCache.size > MAX_PAGE_CACHE) {
      pageCache.delete(pageCache.keys().next().value);
    }
  }

  async function analyzeImage(img) {
    if (destroyed || !settings.enabled) return;

    const entry = trackedImages.get(img);
    if (!entry) return;

    const url = getImageUrl(img);
    if (!isThumbnailUrl(url)) {
      entry.url = null;
      entry.result = null;
      clearEntryVisuals(entry);
      return;
    }

    if (!img.complete || img.naturalWidth < 120 || img.naturalHeight < 68) {
      return;
    }

    const detector = settings.detector;
    const key = `${detector}|${url}`;

    if (entry.url === url && entry.detector === detector && entry.result) {
      renderEntry(img, entry);
      return;
    }

    if (entry.pendingKey === key) return;

    // Refresh card/container references in case YouTube moved the <img>.
    entry.card = getCardElement(img);
    entry.container = getContainerElement(img);

    const cached = pageCache.get(key);
    if (cached) {
      entry.url = url;
      entry.detector = detector;
      entry.result = cached;
      renderEntry(img, entry);
      return;
    }

    entry.pendingKey = key;

    try {
      const response = await browser.runtime.sendMessage({
        type: "HSF_ANALYZE",
        url,
        detector,
      });

      if (destroyed || entry.pendingKey !== key) return;
      entry.pendingKey = null;

      // Ignore stale responses if YouTube recycled this <img> for another video while inferring.
      if (getImageUrl(img) !== url || settings.detector !== detector) {
        return;
      }

      if (!response || !response.ok) {
        if (response && response.error && settings.debug) {
          console.warn("[HideShockedFaces]", response.error);
        }
        return;
      }

      setPageCache(key, response);
      entry.url = url;
      entry.detector = detector;
      entry.result = response;
      renderEntry(img, entry);
    } catch (err) {
      if (entry.pendingKey === key) entry.pendingKey = null;
      if (settings.debug) {
        console.warn("[HideShockedFaces] message error:", err);
      }
    }
  }

  function trackImage(img) {
    if (trackedImages.has(img)) {
      const existing = trackedImages.get(img);
      const currentUrl = getImageUrl(img);
      if (existing.url && currentUrl !== existing.url) {
        existing.url = null;
        existing.result = null;
        existing.pendingKey = null;
        clearEntryVisuals(existing);
      }
      return;
    }

    const entry = {
      url: null,
      detector: null,
      result: null,
      pendingKey: null,
      layer: null,
      container: getContainerElement(img),
      card: getCardElement(img),
      resizeObserver: null,
    };

    if (typeof ResizeObserver === "function") {
      entry.resizeObserver = new ResizeObserver(() => {
        if (entry.result) renderEntry(img, entry);
      });
      entry.resizeObserver.observe(img);
    }

    img.addEventListener("load", () => {
      const currentUrl = getImageUrl(img);
      if (currentUrl !== entry.url) {
        entry.result = null;
        entry.url = null;
        entry.pendingKey = null;
        clearEntryVisuals(entry);
      }
      if (settings.enabled) {
        analyzeImage(img);
      }
    });

    trackedImages.set(img, entry);
    if (intersectionObserver) {
      intersectionObserver.observe(img);
    }
  }

  function scanForThumbnails() {
    scanTimer = null;
    if (destroyed) return;

    // Prune detached <img> elements to avoid leaking memory during long YouTube sessions.
    for (const [img, entry] of trackedImages.entries()) {
      if (!img.isConnected) {
        if (intersectionObserver) intersectionObserver.unobserve(img);
        if (entry.resizeObserver) entry.resizeObserver.disconnect();
        clearEntryVisuals(entry);
        trackedImages.delete(img);
      }
    }

    const imgs = document.querySelectorAll(THUMB_IMG_SELECTOR);
    for (const img of imgs) {
      trackImage(img);
    }
  }

  function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = window.setTimeout(scanForThumbnails, 120);
  }

  function rerenderAll(reanalyze) {
    for (const [img, entry] of trackedImages.entries()) {
      if (!img.isConnected) continue;
      if (!settings.enabled) {
        clearEntryVisuals(entry);
        continue;
      }
      if (reanalyze || !entry.result || entry.detector !== settings.detector) {
        analyzeImage(img);
      } else {
        renderEntry(img, entry);
      }
    }
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!settings.enabled) return;
        for (const item of entries) {
          if (item.isIntersecting) {
            analyzeImage(item.target);
          }
        }
      },
      { rootMargin: "400px 0px" }
    );

    domObserver = new MutationObserver((mutations) => {
      let shouldScan = false;
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.attributeName === "src") {
          const target = mutation.target;
          if (target instanceof HTMLImageElement && trackedImages.has(target)) {
            const entry = trackedImages.get(target);
            const nextUrl = getImageUrl(target);
            if (nextUrl !== entry.url) {
              entry.url = null;
              entry.result = null;
              entry.pendingKey = null;
              clearEntryVisuals(entry);
              if (target.complete && settings.enabled) {
                analyzeImage(target);
              }
            }
          }
        } else if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
          shouldScan = true;
        }
      }
      if (shouldScan) scheduleScan();
    });

    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });

    window.addEventListener("yt-navigate-finish", scheduleScan, { passive: true });
    window.addEventListener("resize", () => rerenderAll(false), { passive: true });
  }

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;

    const prevDetector = settings.detector;
    const prevEnabled = settings.enabled;
    const nextRaw = { ...settings };
    for (const [key, change] of Object.entries(changes)) {
      nextRaw[key] = change.newValue;
    }
    settings = sanitizeSettings(nextRaw);

    const detectorChanged = settings.detector !== prevDetector;
    const justEnabled = settings.enabled && !prevEnabled;
    rerenderAll(detectorChanged || justEnabled);
  });

  async function init() {
    const stored = await browser.storage.local.get(DEFAULT_SETTINGS);
    settings = sanitizeSettings(stored);
    setupObservers();
    scanForThumbnails();
  }

  init().catch((err) => {
    console.warn("[HideShockedFaces] initialization failed:", err);
  });
})();
