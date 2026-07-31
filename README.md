# バナストxDM

Chrome extension for automating BannerGen image generation, CR prediction setup, prediction-result collection, ranked image capture, and ranking Excel output.

## Install

1. Clone or download this repository.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on `Developer mode`.
4. Click `Load unpacked`.
5. Select the cloned repository folder, the folder that contains `manifest.json`.

The extension button opens a small popup window. Downloads are saved under Chrome's configured download folder, inside `BannerGen/<run-time>/`.

## Main Features

- BannerGen auto-fill and auto-generate for 1 tab, 5 tabs, or 30-tab / 100-image mode.
- Up to 5 appeal points. Each filled point is generated separately and saved into its own folder.
- Generated image download and per-run folder management.
- CR prediction setup from generated images and Excel parameters.
- Prediction result collection with Shift+S percentage display, ranked screenshot capture, best-image extraction, and Excel ranking output.
- Basic retry handling for BannerGen `429` rate-limit responses by closing the failed tab and opening a replacement tab.

## Target Sites

- `https://banner-gen.lab.stg.d-cri.jp/`
- `https://mugen-ai-ad.d-cri.jp/cr-prediction`

No file URL access is needed for these sites.
