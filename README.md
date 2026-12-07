# Temu to Google Sheets Collector (Chrome Extension MV3)

A Manifest V3 Chrome extension that automatically extracts **Product Title**, **Sold Count**, **Price**, and **Square Uncropped Images** (`1:1` contain-padded with zero cropping) from Temu product pages and appends each product directly to your configurable **Google Sheet**.

## Features

- **1-Click Auto Collection & Save**: Open any Temu product page and click the extension icon to automatically extract product details, generate square images, and append a row to Google Sheets.
- **Extracted Fields**:
  - **Product Title** (extracted from `window.rawData`, `<h1>`, JSON-LD, and `og:title`)
  - **Sold** (e.g., `10K+ sold`)
  - **Price** (active sale price, ignoring strikethrough MSRP)
  - **Square Uncropped Images** (`1–10` images rendered concurrently onto a `1:1` `OffscreenCanvas` using contain-fit scaling — **100% of the image preserved, zero cropping**)
- **Fast Progressive UI**: Displays title, sold, price, and square image previews immediately as they finish, while saving to Google Sheets in the background.
- **Duplicate Save Protection**: Single-flight session locks, `Saved ✓` button state, and server-side `requestId` caching in Apps Script prevent accidental duplicate rows on single or repeated clicks.
- **Full Google Sheet Configuration**:
  - **Google Apps Script Web App mode** (no Google Cloud Console setup required; uploads square images to Google Drive and embeds them inside Sheet cells via `=IMAGE()` or inline `CellImage`)
  - **Direct Google Sheets API v4 mode** (Spreadsheet ID + OAuth access token)
  - Customizable **Sheet Tab Name**, **Google Drive Folder**, **Column Headers & Enabled Fields**, **Square Output Size** (`600` / `800` / `1000` / `1200` px), **Padding Background** (`White`, `Black`, `Transparent`, `Soft Blur`), **Image Format** (`JPEG` / `PNG`), and **Auto-Download** toggle.

## Project Structure

```text
├── manifest.json                 # Chrome Extension Manifest V3 config
├── apps-script/
│   └── Code.gs                   # Google Apps Script Web App receiver
├── background/
│   └── service-worker.js         # Extraction coordinator, parallel image pipeline & single-flight save lock
├── content/
│   └── extractor.js              # Temu DOM & JSON-LD product extractor
├── shared/
│   ├── config.js                 # Settings schema, defaults & storage helpers
│   ├── square-image.js           # Parallel 1:1 no-crop OffscreenCanvas image processor
│   └── sheets-client.js          # Apps Script & Sheets API v4 client with retry
├── popup/
│   ├── popup.html                # Extension popup UI
│   ├── popup.css                 # Popup styles
│   └── popup.js                  # Progressive popup logic & duplicate-click protection
├── options/
│   ├── options.html              # Google Sheet & square image configuration page
│   ├── options.css               # Configuration page styles
│   └── options.js                # Form validation, Apps Script copy & connection tester
└── icons/
    ├── icon-16.png
    ├── icon-48.png
    └── icon-128.png
```

## Installation (Chrome Unpacked)

1. Clone or download this repository:
   ```bash
   git clone https://github.com/codesuab/temu-data-collect.git
   ```
2. Open `chrome://extensions/` in Google Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the cloned `temu-data-collect` folder.

## Google Sheet Setup (1-Minute Apps Script Method)

1. Click the extension icon &rarr; **Configure** (or right-click the extension icon &rarr; **Options**).
2. Click **Copy Apps Script (Code.gs)** (the same code is in [`apps-script/Code.gs`](apps-script/Code.gs)).
3. Open your target Google Sheet in a browser and go to **Extensions &rarr; Apps Script**.
4. Replace the editor contents with the copied script and click **Save**.
5. Click **Deploy &rarr; New deployment &rarr; Select type: Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
6. Authorize permissions when prompted, then copy the generated **Web app URL** (`https://script.google.com/macros/s/.../exec`).
7. Paste the Web App URL into the extension's Configuration page, click **Test Connection**, customize your tab name/columns/image settings, and click **Save Configuration**.

> **Note:** Whenever you update `Code.gs` in Apps Script, create a **New deployment** (or manage deployments &rarr; New version) so the live Web App URL picks up the latest script changes.

## Usage

1. Navigate to any Temu product page (`https://www.temu.com/...`).
2. Click the **Temu to Google Sheet** extension icon.
3. Verify the extracted **Title**, **Sold**, **Price**, and **Square Images (No Crop)** previews.
4. Your row is automatically appended to the configured Google Sheet (or click **Save to Sheet** / **Download Imgs** as needed).

## License

See [LICENSE](LICENSE).
