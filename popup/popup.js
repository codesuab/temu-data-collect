import { getSettings, isSheetConfigured, isTemuProductUrl } from '../shared/config.js';

const statusBanner = document.getElementById('status-banner');
const statusText = document.getElementById('status-text');
const sheetBadge = document.getElementById('sheet-badge');
const setupCallout = document.getElementById('setup-callout');

const fieldTitle = document.getElementById('field-title');
const fieldSold = document.getElementById('field-sold');
const fieldPrice = document.getElementById('field-price');

const imagesGrid = document.getElementById('images-grid');
const imagesMeta = document.getElementById('images-meta');
const productForm = document.getElementById('product-form');

const saveBtn = document.getElementById('save-btn');
const recollectBtn = document.getElementById('recollect-btn');
const downloadBtn = document.getElementById('download-btn');
const openOptionsBtn = document.getElementById('open-options-btn');
const calloutOptionsBtn = document.getElementById('callout-options-btn');

const sheetLinkRow = document.getElementById('sheet-link-row');
const openSheetLink = document.getElementById('open-sheet-link');
const savedRowLabel = document.getElementById('saved-row-label');

let activeTabId = null;
let currentProductData = null;
let currentSquareImages = [];
let currentSettings = null;
let isBusy = false;
let isSaved = false;
let lastSavedSignature = '';
let lastSaveClickTime = 0;

let hasSaveError = false;

function getCurrentSignature() {
  return `${fieldTitle.value.trim()}|${fieldSold.value.trim()}|${fieldPrice.value.trim()}`;
}

function setStatus(type, message) {
  statusBanner.className = `status-banner status-${type}`;
  statusText.textContent = message;
}

function updateSaveButtonState() {
  if (isBusy || !currentProductData) {
    saveBtn.disabled = true;
    return;
  }
  if (isSaved && getCurrentSignature() === lastSavedSignature) {
    saveBtn.textContent = 'Saved ✓';
    saveBtn.disabled = true;
  } else if (isSaved) {
    saveBtn.textContent = 'Save Updated';
    saveBtn.disabled = false;
  } else if (hasSaveError) {
    saveBtn.textContent = 'Retry Save';
    saveBtn.disabled = false;
  } else {
    saveBtn.textContent = 'Save to Sheet';
    saveBtn.disabled = false;
  }
}

function setBusy(busy) {
  isBusy = busy;
  recollectBtn.disabled = busy;
  downloadBtn.disabled = busy || currentSquareImages.filter((i) => i.ok).length === 0;
  updateSaveButtonState();
}

function renderImages(squareImages) {
  imagesGrid.textContent = '';
  const valid = squareImages.filter((img) => img.ok);
  imagesMeta.textContent = `${valid.length} square (${currentSettings?.squareSize || 800}px)`;

  if (valid.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-images';
    empty.textContent = 'No product images were extracted.';
    imagesGrid.appendChild(empty);
    downloadBtn.disabled = true;
    return;
  }

  for (const img of valid) {
    const card = document.createElement('div');
    card.className = 'img-card';

    const el = document.createElement('img');
    el.src = img.dataUrl;
    el.alt = `Square product image ${img.index}`;

    const badge = document.createElement('div');
    badge.className = 'img-badge';
    badge.textContent = `${img.origWidth}x${img.origHeight} -> ${img.width}x${img.height}`;
    badge.title = `Original ${img.origWidth}x${img.origHeight}, square padded ${img.width}x${img.height} (no crop)`;

    card.append(el, badge);
    imagesGrid.appendChild(card);
  }
  downloadBtn.disabled = isBusy;
}

function showSheetResult(saveResult) {
  if (!saveResult?.spreadsheetUrl) return;
  openSheetLink.href = saveResult.spreadsheetUrl;
  savedRowLabel.textContent = saveResult.rowNumber
    ? `Saved to ${saveResult.sheetName} (Row ${saveResult.rowNumber})`
    : `Saved to ${saveResult.sheetName}`;
  sheetLinkRow.hidden = false;
}

function applyExtractedFields(productData) {
  currentProductData = productData;
  fieldTitle.value = productData.title || '';
  fieldSold.value = productData.sold || '';
  fieldPrice.value = productData.price || '';
}

// Listen for progressive updates from service worker so data appears immediately
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'COLLECT_PROGRESS') return;
  if (activeTabId && message.tabId && message.tabId !== activeTabId) return;

  if (message.stage === 'extracted' && message.productData) {
    applyExtractedFields(message.productData);
    setStatus('info', 'Product details collected! Preparing square uncropped images...');
  } else if (message.stage === 'images_ready') {
    if (message.productData) applyExtractedFields(message.productData);
    if (Array.isArray(message.squareImages)) {
      currentSquareImages = message.squareImages;
      renderImages(currentSquareImages);
    }
    if (currentSettings?.autoSaveOnCollect && isSheetConfigured(currentSettings)) {
      setStatus('info', 'Square images ready. Saving to Google Sheet...');
    }
  }
});

async function runCollect({ forceSave = false } = {}) {
  if (isBusy) return;
  isSaved = false;
  hasSaveError = false;
  lastSavedSignature = '';
  setBusy(true);
  sheetLinkRow.hidden = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !isTemuProductUrl(tab.url)) {
      setStatus('error', 'Open a Temu product page (temu.com) first, then click this extension.');
      return;
    }
    activeTabId = tab.id;

    const configured = isSheetConfigured(currentSettings);
    setStatus('info', 'Collecting product title, sold, and price...');

    const response = await chrome.runtime.sendMessage({
      type: 'COLLECT_AND_SAVE',
      tabId: tab.id,
      forceSave,
      requestId: crypto.randomUUID()
    });

    if (!response?.ok) {
      throw new Error(response?.error || 'Collection failed.');
    }

    applyExtractedFields(response.productData);
    currentSquareImages = response.squareImages || [];
    renderImages(currentSquareImages);

    if (response.saveError) {
      isSaved = false;
      hasSaveError = true;
      setStatus('error', `Collected data, but Google Sheet save failed: ${response.saveError}`);
    } else if (response.saveResult) {
      isSaved = true;
      hasSaveError = false;
      lastSavedSignature = getCurrentSignature();
      const rowText = response.saveResult.rowNumber ? ` (Row ${response.saveResult.rowNumber})` : '';
      setStatus(
        'success',
        response.alreadySaved
          ? `Already saved to "${response.saveResult.sheetName}"${rowText}.`
          : `Collected & saved to "${response.saveResult.sheetName}"${rowText}!`
      );
      showSheetResult(response.saveResult);
    } else if (!configured) {
      setStatus('success', 'Collected! Configure your Google Sheet below to save rows automatically.');
    } else {
      setStatus('success', 'Collected product data and square images. Click "Save to Sheet" to store.');
    }
  } catch (err) {
    setStatus('error', err?.message || 'Failed to collect product data.');
  } finally {
    setBusy(false);
  }
}

async function saveCurrentToSheet(event) {
  event.preventDefault();

  const now = Date.now();
  if (isBusy || !currentProductData || now - lastSaveClickTime < 800) return;
  if (isSaved && getCurrentSignature() === lastSavedSignature) return;

  if (!isSheetConfigured(currentSettings)) {
    chrome.runtime.openOptionsPage();
    return;
  }

  // Lock immediately before any await
  lastSaveClickTime = now;
  const allowDuplicate = isSaved;
  setBusy(true);
  saveBtn.textContent = 'Saving...';
  setStatus('info', 'Saving to Google Sheet...');

  try {
    const editedData = {
      ...currentProductData,
      title: fieldTitle.value.trim(),
      sold: fieldSold.value.trim(),
      price: fieldPrice.value.trim()
    };

    const response = await chrome.runtime.sendMessage({
      type: 'SAVE_TO_SHEET',
      productData: editedData,
      squareImages: currentSquareImages,
      allowDuplicate,
      requestId: crypto.randomUUID()
    });

    if (!response?.ok) {
      throw new Error(response?.error || 'Failed to save to Google Sheet.');
    }

    currentProductData = editedData;
    isSaved = true;
    hasSaveError = false;
    lastSavedSignature = getCurrentSignature();
    const rowText = response.saveResult.rowNumber ? ` (Row ${response.saveResult.rowNumber})` : '';
    setStatus(
      'success',
      response.alreadySaved
        ? `Already saved to "${response.saveResult.sheetName}"${rowText}.`
        : `Saved to "${response.saveResult.sheetName}"${rowText}!`
    );
    showSheetResult(response.saveResult);
  } catch (err) {
    hasSaveError = true;
    setStatus('error', err?.message || 'Save failed.');
  } finally {
    setBusy(false);
  }
}

async function handleDownloadImages() {
  if (isBusy || currentSquareImages.length === 0) return;
  downloadBtn.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_SQUARE_IMAGES',
      squareImages: currentSquareImages
    });
    if (response?.ok) {
      setStatus('success', `Downloaded ${response.count} square image(s) to Downloads/Temu-Square-Images.`);
    }
  } catch (err) {
    setStatus('error', err?.message || 'Failed to download images.');
  } finally {
    downloadBtn.disabled = false;
  }
}

function openOptions() {
  chrome.runtime.openOptionsPage();
}

// Register UI listeners synchronously before awaiting storage
openOptionsBtn.addEventListener('click', openOptions);
calloutOptionsBtn.addEventListener('click', openOptions);
productForm.addEventListener('submit', saveCurrentToSheet);
recollectBtn.addEventListener('click', () => runCollect({ forceSave: false }));
downloadBtn.addEventListener('click', handleDownloadImages);
fieldTitle.addEventListener('input', updateSaveButtonState);
fieldSold.addEventListener('input', updateSaveButtonState);
fieldPrice.addEventListener('input', updateSaveButtonState);

document.addEventListener('DOMContentLoaded', async () => {
  currentSettings = await getSettings();
  const configured = isSheetConfigured(currentSettings);
  setupCallout.hidden = configured;
  sheetBadge.textContent = configured
    ? `Sheet: ${currentSettings.sheetName} (${currentSettings.connectionMode === 'sheets_api' ? 'API' : 'Apps Script'})`
    : 'Not configured yet';

  if (currentSettings.autoCollectOnOpen) {
    await runCollect({ forceSave: false });
  }
});
