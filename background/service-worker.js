import {
  STORAGE_KEYS,
  getSettings,
  addHistoryEntry,
  isSheetConfigured,
  isTemuProductUrl
} from '../shared/config.js';
import { processSquareImages } from '../shared/square-image.js';
import { saveProductToGoogleSheet, testGoogleSheetConnection } from '../shared/sheets-client.js';

// Single-flight coalescing within active SW turn (persistent locks/history live in chrome.storage.session)
const activeCollectPromises = new Map();
const activeSavePromises = new Map();

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    const current = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
    if (!current[STORAGE_KEYS.SETTINGS]) {
      await getSettings();
    }
  }
});

function extractTemuMainWorld() {
  try {
    const clean = (val) => String(val ?? '').replace(/\s+/g, ' ').trim();
    const result = {
      title: '',
      sold: '',
      price: '',
      images: []
    };

    const raw =
      window.rawData ||
      window.__INITIAL_STATE__ ||
      window.__PRELOADED_STATE__ ||
      null;

    if (!raw || typeof raw !== 'object') {
      return result;
    }

    const visited = new WeakSet();
    const queue = [{ node: raw, depth: 0 }];
    let goodsObj = null;

    while (queue.length > 0) {
      const { node, depth } = queue.shift();
      if (!node || typeof node !== 'object' || visited.has(node) || depth > 7) continue;
      visited.add(node);

      if (!Array.isArray(node)) {
        if (
          typeof node.goodsName === 'string' ||
          typeof node.goodsTitle === 'string' ||
          (Array.isArray(node.gallery) && node.gallery.length > 0 && (node.goodsId || node.minOnSalePriceGroup || node.sideSalesTip))
        ) {
          goodsObj = node;
          break;
        }
        for (const key of Object.keys(node)) {
          const child = node[key];
          if (child && typeof child === 'object') {
            queue.push({ node: child, depth: depth + 1 });
          }
        }
      } else {
        for (let i = 0; i < Math.min(node.length, 25); i++) {
          if (node[i] && typeof node[i] === 'object') {
            queue.push({ node: node[i], depth: depth + 1 });
          }
        }
      }
    }

    const target = goodsObj || raw.store?.goods || raw.goods || {};

    if (typeof target.goodsName === 'string') result.title = clean(target.goodsName);
    else if (typeof target.goodsTitle === 'string') result.title = clean(target.goodsTitle);

    const soldRaw =
      target.sideSalesTip ||
      target.salesTip ||
      target.soldCountString ||
      target.salesNumStr ||
      '';
    if (soldRaw) {
      result.sold = clean(soldRaw);
    }

    const currency =
      raw.store?.currency ||
      target.currency ||
      target.currencySymbol ||
      '';

    const priceCandidate =
      target.minOnSalePriceGroupStr ||
      target.minPriceStr ||
      target.priceStr ||
      target.salePriceStr ||
      target.normalPriceStr ||
      '';

    if (priceCandidate) {
      const pStr = clean(priceCandidate);
      result.price = currency && !/^[$£€¥₹]|^[A-Z]{2}\$/.test(pStr) ? `${currency}${pStr}` : pStr;
    } else if (typeof target.minOnSalePrice === 'number' && target.minOnSalePrice > 0) {
      const formatted = (target.minOnSalePrice / 100).toFixed(2);
      result.price = `${currency || '$'}${formatted}`;
    }

    const galleries = [
      target.gallery,
      target.goodsGallery,
      target.topGallery,
      raw.store?.goods?.gallery
    ];
    for (const list of galleries) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const url = typeof item === 'string' ? item : (item?.url || item?.imgUrl || item?.src);
        if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
          result.images.push(url);
        }
      }
    }

    return result;
  } catch {
    return { title: '', sold: '', price: '', images: [] };
  }
}

function optimizeTemuImageUrl(url, targetWidth = 1000) {
  try {
    const parsed = new URL(url);
    if (/kwcdn\.com$/i.test(parsed.hostname) || parsed.hostname.endsWith('.kwcdn.com')) {
      return `${parsed.origin}${parsed.pathname}?imageView2/2/w/${targetWidth}/q/88/format/webp`;
    }
    return parsed.href;
  } catch {
    return url;
  }
}

function stripImageQuery(url) {
  try {
    const parsed = new URL(url);
    if (/kwcdn\.com$/i.test(parsed.hostname) || parsed.hostname.endsWith('.kwcdn.com')) {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return parsed.href;
  } catch {
    return url;
  }
}

function mergeProductData(mainData, domData, tab, targetWidth) {
  const seen = new Set();
  const images = [];

  const pushImg = (rawUrl, cleanUrl, fastUrl, source) => {
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;
    const clean = cleanUrl || stripImageQuery(rawUrl);
    const fast = fastUrl || optimizeTemuImageUrl(rawUrl, targetWidth);
    const key = clean.split('?')[0];
    if (!key || seen.has(key)) return;
    seen.add(key);
    images.push({ fastUrl: fast, cleanUrl: clean, rawUrl, source });
  };

  for (const url of mainData?.images || []) {
    pushImg(url, stripImageQuery(url), optimizeTemuImageUrl(url, targetWidth), 'rawData');
  }
  for (const item of domData?.images || []) {
    pushImg(item.rawUrl, item.cleanUrl, item.fastUrl, item.source);
  }

  return {
    title: mainData?.title || domData?.title || '',
    sold: mainData?.sold || domData?.sold || '',
    price: mainData?.price || domData?.price || '',
    productUrl: domData?.productUrl || tab.url || '',
    collectedAt: new Date().toISOString(),
    images
  };
}

function getCanonicalProductId(productUrl) {
  try {
    const parsed = new URL(productUrl);
    const gMatch = parsed.pathname.match(/-g-(\d+)\.html/i);
    if (gMatch) return `goods_${gMatch[1]}`;
    const qGoods = parsed.searchParams.get('goods_id');
    if (qGoods) return `goods_${qGoods}`;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(productUrl || '');
  }
}

function buildDedupeKey(productData, settings) {
  const productId = getCanonicalProductId(productData.productUrl);
  const sheetTarget = settings.connectionMode === 'sheets_api'
    ? `api:${settings.spreadsheetId}:${settings.sheetName}`
    : `gas:${settings.appsScriptUrl}:${settings.spreadsheetId}:${settings.sheetName}`;
  return `${productId}::${sheetTarget}`;
}

function buildContentSignature(productData) {
  return `${(productData.title || '').trim()}|${(productData.sold || '').trim()}|${(productData.price || '').trim()}`;
}

async function getSavedRecord(dedupeKey) {
  const data = await chrome.storage.session.get(STORAGE_KEYS.SAVED_DEDUPE);
  const map = data[STORAGE_KEYS.SAVED_DEDUPE] || {};
  return map[dedupeKey] || null;
}

async function setSavedRecord(dedupeKey, record) {
  const data = await chrome.storage.session.get(STORAGE_KEYS.SAVED_DEDUPE);
  const map = data[STORAGE_KEYS.SAVED_DEDUPE] || {};
  map[dedupeKey] = record;
  await chrome.storage.session.set({ [STORAGE_KEYS.SAVED_DEDUPE]: map });
}

async function acquireSessionSaveLock(dedupeKey) {
  const data = await chrome.storage.session.get(STORAGE_KEYS.ACTIVE_LOCKS);
  const locks = data[STORAGE_KEYS.ACTIVE_LOCKS] || {};
  const existingTs = locks[dedupeKey];
  if (existingTs && Date.now() - existingTs < 25000) {
    return false;
  }
  locks[dedupeKey] = Date.now();
  await chrome.storage.session.set({ [STORAGE_KEYS.ACTIVE_LOCKS]: locks });
  return true;
}

async function releaseSessionSaveLock(dedupeKey) {
  const data = await chrome.storage.session.get(STORAGE_KEYS.ACTIVE_LOCKS);
  const locks = data[STORAGE_KEYS.ACTIVE_LOCKS] || {};
  delete locks[dedupeKey];
  await chrome.storage.session.set({ [STORAGE_KEYS.ACTIVE_LOCKS]: locks });
}

async function getDomData(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_TEMU_DOM' });
    if (response?.ok) return response.data;
    throw new Error(response?.error || 'Content script extraction failed');
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/extractor.js']
    });
    const retry = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_TEMU_DOM' });
    if (retry?.ok) return retry.data;
    throw new Error(retry?.error || 'Could not extract data from this Temu tab');
  }
}

async function getMainWorldData(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: extractTemuMainWorld
    });
    return result || null;
  } catch {
    return null;
  }
}

function emitProgress(payload) {
  try {
    chrome.runtime.sendMessage({ type: 'COLLECT_PROGRESS', ...payload }).catch(() => {});
  } catch {
    // Popup may be closed
  }
}

async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    // Ignore badge errors
  }
}

async function downloadSquareImages(squareImages) {
  const downloaded = [];
  for (const img of squareImages) {
    if (!img.ok || !img.dataUrl) continue;
    try {
      const id = await chrome.downloads.download({
        url: img.dataUrl,
        filename: `Temu-Square-Images/${img.fileName}`,
        saveAs: false
      });
      downloaded.push(id);
    } catch {
      // Ignore individual download errors
    }
  }
  return downloaded;
}

async function performSingleSave({ productData, squareImages, settings, requestId, allowDuplicate = false }) {
  const dedupeKey = buildDedupeKey(productData, settings);
  const signature = buildContentSignature(productData);

  if (!allowDuplicate) {
    const existing = await getSavedRecord(dedupeKey);
    if (existing && existing.signature === signature) {
      return {
        alreadySaved: true,
        saveResult: existing.saveResult
      };
    }
  }

  // Coalesce concurrent save calls for the exact same product/sheet
  if (activeSavePromises.has(dedupeKey)) {
    return activeSavePromises.get(dedupeKey);
  }

  const savePromise = (async () => {
    const gotLock = await acquireSessionSaveLock(dedupeKey);
    if (!gotLock) {
      const existing = await getSavedRecord(dedupeKey);
      if (existing) {
        return { alreadySaved: true, saveResult: existing.saveResult };
      }
      throw new Error('Save already in progress for this product. Please wait a moment.');
    }

    try {
      const effectiveReqId = requestId || crypto.randomUUID();
      const saveResult = await saveProductToGoogleSheet(productData, squareImages, settings, effectiveReqId);

      await setSavedRecord(dedupeKey, {
        signature,
        saveResult,
        savedAt: new Date().toISOString()
      });

      await flashBadge('OK', '#188038');
      await addHistoryEntry({
        title: productData.title,
        sold: productData.sold,
        price: productData.price,
        productUrl: productData.productUrl,
        imageCount: squareImages.filter((i) => i.ok).length,
        rowNumber: saveResult.rowNumber,
        sheetName: saveResult.sheetName,
        spreadsheetUrl: saveResult.spreadsheetUrl,
        savedAt: new Date().toISOString(),
        status: 'saved'
      });

      return {
        alreadySaved: false,
        saveResult
      };
    } finally {
      await releaseSessionSaveLock(dedupeKey);
    }
  })();

  activeSavePromises.set(dedupeKey, savePromise);
  try {
    return await savePromise;
  } finally {
    activeSavePromises.delete(dedupeKey);
  }
}

async function executeCollectAndSave(message) {
  const settings = await getSettings();
  let tab;
  if (message.tabId) {
    tab = await chrome.tabs.get(message.tabId);
  } else {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  }

  if (!tab?.id || !isTemuProductUrl(tab.url)) {
    throw new Error('Open a Temu product page (temu.com) to collect product data.');
  }

  // Run MAIN-world state extraction and DOM extraction concurrently
  let [domSettled, mainSettled] = await Promise.allSettled([
    getDomData(tab.id),
    getMainWorldData(tab.id)
  ]);

  if (domSettled.status === 'rejected' && mainSettled.status === 'rejected') {
    throw new Error(domSettled.reason?.message || 'Could not extract data from this Temu tab.');
  }

  let domData = domSettled.status === 'fulfilled' ? domSettled.value : null;
  let mainData = mainSettled.status === 'fulfilled' ? mainSettled.value : null;

  if (domData?.blocked) {
    throw new Error(domData.error);
  }

  const targetDownloadWidth = Math.max(settings.squareSize || 800, 800);
  let productData = mergeProductData(mainData, domData, tab, targetDownloadWidth);

  // If page was still hydrating on very first click, wait briefly and retry extraction once
  if (!productData.title || !productData.price || productData.images.length === 0) {
    await new Promise((r) => setTimeout(r, 450));
    const [domRetry, mainRetry] = await Promise.allSettled([
      getDomData(tab.id),
      getMainWorldData(tab.id)
    ]);
    domData = domRetry.status === 'fulfilled' ? domRetry.value : domData;
    mainData = mainRetry.status === 'fulfilled' ? mainRetry.value : mainData;
    if (domData?.blocked) {
      throw new Error(domData.error);
    }
    productData = mergeProductData(mainData, domData, tab, targetDownloadWidth);
  }

  if (!productData.title && !productData.price && productData.images.length === 0) {
    throw new Error('Could not find product details on this page. Make sure the Temu product page has finished loading.');
  }

  // Push extracted text fields to popup immediately before image fetching completes
  emitProgress({
    stage: 'extracted',
    tabId: tab.id,
    productData
  });

  // Fetch and convert all square no-crop images concurrently
  const squareImages = await processSquareImages(productData.images, {
    maxCount: settings.imageCount,
    squareSize: settings.squareSize,
    background: settings.squareBackground,
    format: settings.imageFormat,
    quality: settings.imageQuality,
    imageMode: settings.imageMode,
    slugPrefix: productData.title || 'temu-product'
  });

  emitProgress({
    stage: 'images_ready',
    tabId: tab.id,
    productData,
    squareImages
  });

  if (settings.autoDownloadImages) {
    await downloadSquareImages(squareImages);
  }

  let saveResult = null;
  let saveError = null;
  let alreadySaved = false;
  const configured = isSheetConfigured(settings);
  const shouldSave = Boolean(message.forceSave || settings.autoSaveOnCollect);

  if (shouldSave && configured) {
    try {
      const outcome = await performSingleSave({
        productData,
        squareImages,
        settings,
        requestId: message.requestId,
        allowDuplicate: Boolean(message.allowDuplicate)
      });
      saveResult = outcome.saveResult;
      alreadySaved = outcome.alreadySaved;
    } catch (err) {
      saveError = err?.message || String(err);
      await flashBadge('ERR', '#D93025');
      await addHistoryEntry({
        title: productData.title,
        sold: productData.sold,
        price: productData.price,
        productUrl: productData.productUrl,
        imageCount: squareImages.filter((i) => i.ok).length,
        savedAt: new Date().toISOString(),
        status: 'failed',
        error: saveError
      });
    }
  }

  await chrome.storage.session.set({
    [STORAGE_KEYS.LAST_EXTRACT]: {
      tabId: tab.id,
      productData,
      squareImagesCount: squareImages.length,
      savedAt: new Date().toISOString()
    }
  });

  return {
    productData,
    squareImages,
    sheetConfigured: configured,
    shouldSave,
    alreadySaved,
    saveResult,
    saveError
  };
}

async function handleCollectAndSave(message) {
  const key = String(message.tabId || 'active');
  if (activeCollectPromises.has(key)) {
    return activeCollectPromises.get(key);
  }
  const promise = executeCollectAndSave(message);
  activeCollectPromises.set(key, promise);
  try {
    return await promise;
  } finally {
    activeCollectPromises.delete(key);
  }
}

async function handleSaveExisting(message) {
  const settings = await getSettings();
  if (!isSheetConfigured(settings)) {
    throw new Error('Google Sheet is not configured yet. Click "Configure" to set it up.');
  }

  const outcome = await performSingleSave({
    productData: message.productData,
    squareImages: message.squareImages || [],
    settings,
    requestId: message.requestId,
    allowDuplicate: Boolean(message.allowDuplicate)
  });

  return outcome;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === 'COLLECT_AND_SAVE') {
        const result = await handleCollectAndSave(message);
        sendResponse({ ok: true, ...result });
      } else if (message?.type === 'SAVE_TO_SHEET') {
        const outcome = await handleSaveExisting(message);
        sendResponse({ ok: true, ...outcome });
      } else if (message?.type === 'DOWNLOAD_SQUARE_IMAGES') {
        const ids = await downloadSquareImages(message.squareImages || []);
        sendResponse({ ok: true, count: ids.length });
      } else if (message?.type === 'TEST_SHEET_CONNECTION') {
        const result = await testGoogleSheetConnection(message.settings);
        sendResponse({ ok: true, result });
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
