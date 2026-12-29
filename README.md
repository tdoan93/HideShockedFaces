# Hide Shocked Faces (Firefox MV3)

A zero-build Firefox Manifest V3 addon that scans YouTube thumbnails using [`@vladmandic/face-api`](https://github.com/vladmandic/face-api) and hides shocked/clickbait faces (or the entire video suggestion).

## Why this avoids the OpenCV.js XML issue

Instead of Emscripten's virtual filesystem and Haar cascade `.xml` files, `@vladmandic/face-api` loads standard JSON manifests and binary `.bin` weights via `fetch()` using `browser.runtime.getURL("models")`. Inference runs inside the Firefox MV3 background event page (with `host_permissions` for `https://i.ytimg.com/*`), avoiding YouTube's CSP and CORS canvas tainting.

## Project Structure

```text
HideShockedFaces/
├── manifest.json                 # Firefox MV3 manifest
├── icons/icon.svg                # Toolbar & addon icon
├── lib/face-api.js               # Placeholder until download script is run
├── models/                       # Created by scripts/download-assets.sh
├── scripts/download-assets.sh    # Downloads face-api.js + model weights
└── src/
    ├── shared/defaults.js        # Settings defaults, validation, shock score
    ├── background/analyzer.js    # Model loader, queue, LRU cache, inference
    ├── content/youtube.js        # Thumbnail observer, object-fit box mapping
    ├── content/youtube.css       # Face cover, blur, hide, and debug styles
    └── popup/                    # Toolbar popup settings & status UI
```

## Setup

### 1. Download `@vladmandic/face-api` and model weights

No Node.js/bundler is required. From the project root, run:

```bash
./scripts/download-assets.sh
```

This downloads:
- `lib/face-api.js` (`@vladmandic/face-api@1.7.15`)
- `models/tiny_face_detector_model*` (~190 KB, fast default detector)
- `models/ssd_mobilenetv1_model*` (~5.4 MB, higher accuracy on small/angled faces)
- `models/face_expression_model*` (~322 KB, 7 facial expression classes)

To use a different package version, set `FACE_API_VERSION`:

```bash
FACE_API_VERSION=1.7.15 ./scripts/download-assets.sh
```

### 2. Load the addon in Firefox

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` in this directory.
4. Open YouTube and click the **Hide Shocked Faces** toolbar icon to tweak settings.

> **Tip:** Enable **Debug overlay** in the popup to see bounding boxes and `S:<surprised>% F:<fearful>% (<score>%)` labels on YouTube thumbnails while tuning your threshold.

## Settings

- **Action:** Hide face (opaque cover), Blur face, or Hide whole video suggestion.
- **Face detector model:**
  - `Tiny Face Detector` (~190 KB): faster, lighter on CPU/GPU.
  - `SSD MobileNet v1` (~5.4 MB): better recall on small, cropped, or tilted thumbnail faces.
- **Shocked threshold:** Minimum score (10%–95%) required to trigger hiding.
- **Face mask padding:** Extra margin (0%–40%) around detected face boxes.
- **Count fearful:** Uses `min(1, surprised + 0.5 × fearful)` because exaggerated clickbait thumbnails often split probability between `surprised` and `fearful`.
- **Debug overlay:** Draws dashed green/red boxes and raw scores without hiding video cards.

Changing thresholds, padding, action mode, or debug mode updates visible thumbnails immediately without re-running inference.

## Packaging as `.xpi`

```bash
zip -r hide-shocked-faces.xpi manifest.json icons lib models src \
  -x "*.DS_Store"
```

*(Make sure you have run `./scripts/download-assets.sh` first so `lib/face-api.js` and `models/` contain the real files.)*

## Troubleshooting

- **Popup says `face-api.js not installed`:** Run `./scripts/download-assets.sh`, then click **Reload** next to the addon in `about:debugging`.
- **Slow first thumbnail scan:** Normal—models and WebGL shaders are lazily loaded on the first YouTube thumbnail. Subsequent scans are cached in memory.
- **Missing faces or false positives:** Try switching the detector to **SSD MobileNet v1**, enable **Debug overlay**, and tune the **Shocked threshold**.
- **AMO publishing note:** Because `lib/face-api.js` is bundled locally and minified, Mozilla Add-ons (AMO) review may ask for the pinned upstream npm package/source link (`@vladmandic/face-api@1.7.15`).
