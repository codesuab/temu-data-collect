export const STORAGE_KEYS = {
  SETTINGS: 'temuSheetSettings',
  HISTORY: 'temuCollectionHistory',
  LAST_EXTRACT: 'temuLastExtract',
  SAVED_DEDUPE: 'temuSavedDedupe',
  ACTIVE_LOCKS: 'temuActiveLocks'
};

export const DEFAULT_COLUMNS = [
  { key: 'title', header: 'Product Title', enabled: true },
  { key: 'sold', header: 'Sold', enabled: true },
  { key: 'price', header: 'Price', enabled: true },
  { key: 'productUrl', header: 'Product URL', enabled: true },
  { key: 'collectedAt', header: 'Collected At', enabled: true }
];

export const DEFAULT_SETTINGS = {
  connectionMode: 'apps_script', // 'apps_script' | 'sheets_api'
  appsScriptUrl: '',
  spreadsheetId: '',
  sheetsApiToken: '',
  sheetName: 'Temu Products',
  driveFolderName: 'Temu Square Images',
  imageMode: 'drive_formula', // 'drive_formula' | 'drive_url' | 'cell_image_dataurl' | 'original_formula' | 'original_url'
  imageCount: 4,
  squareSize: 800,
  squareBackground: '#ffffff', // '#ffffff' | '#000000' | 'transparent' | 'blur'
  imageFormat: 'image/jpeg', // 'image/jpeg' | 'image/png'
  imageQuality: 0.84,
  autoCollectOnOpen: true,
  autoSaveOnCollect: true,
  autoDownloadImages: false,
  columns: DEFAULT_COLUMNS,
  imageHeaderPrefix: 'Square Image'
};

export async function getSettings() {
  const stored = await chrome.storage.sync.get(STORAGE_KEYS.SETTINGS);
  const raw = stored[STORAGE_KEYS.SETTINGS] || {};
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    columns: Array.isArray(raw.columns) && raw.columns.length > 0
      ? raw.columns.map((c) => ({ ...c }))
      : DEFAULT_COLUMNS.map((c) => ({ ...c }))
  };
}

export async function saveSettings(settings) {
  const normalized = {
    ...DEFAULT_SETTINGS,
    ...settings,
    imageCount: clampInt(settings.imageCount, 1, 10, DEFAULT_SETTINGS.imageCount),
    squareSize: clampInt(settings.squareSize, 300, 2000, DEFAULT_SETTINGS.squareSize),
    imageQuality: Math.min(1, Math.max(0.4, Number(settings.imageQuality) || DEFAULT_SETTINGS.imageQuality))
  };
  await chrome.storage.sync.set({ [STORAGE_KEYS.SETTINGS]: normalized });
  return normalized;
}

export async function getHistory() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  return Array.isArray(stored[STORAGE_KEYS.HISTORY]) ? stored[STORAGE_KEYS.HISTORY] : [];
}

export async function addHistoryEntry(entry) {
  const history = await getHistory();
  const next = [entry, ...history].slice(0, 25);
  await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: next });
  return next;
}

export async function clearHistory() {
  await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: [] });
}

export function buildActiveColumns(settings) {
  const base = (settings.columns || DEFAULT_COLUMNS)
    .filter((col) => col.enabled)
    .map((col) => ({
      key: col.key,
      header: (col.header || col.key).trim()
    }));

  const count = clampInt(settings.imageCount, 1, 10, DEFAULT_SETTINGS.imageCount);
  const prefix = (settings.imageHeaderPrefix || 'Square Image').trim();
  for (let i = 1; i <= count; i++) {
    base.push({
      key: `image_${i}`,
      header: `${prefix} ${i}`
    });
  }
  return base;
}

export function isSheetConfigured(settings) {
  if (settings.connectionMode === 'sheets_api') {
    return Boolean(settings.spreadsheetId?.trim() && settings.sheetsApiToken?.trim());
  }
  return Boolean(settings.appsScriptUrl?.trim());
}

export function isTemuProductUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return /(^|\.)temu\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export const APPS_SCRIPT_CODE = `/**
 * Google Apps Script Web App Receiver for "Temu to Google Sheets Collector"
 * 1. Open your Google Sheet -> Extensions -> Apps Script
 * 2. Paste this code into Code.gs -> Save
 * 3. Deploy -> New deployment -> Web app -> Execute as: Me -> Who has access: Anyone
 */
function doGet() {
  return jsonResponse({ ok: true, service: 'Temu to Google Sheets Collector', status: 'ready' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonResponse({ ok: false, error: 'Sheet is busy. Please try again.' });
  }
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Missing POST body.' });
    }
    var payload = JSON.parse(e.postData.contents);
    var cache = CacheService.getScriptCache();
    var cacheKey = payload.requestId ? ('req_' + String(payload.requestId)) : '';
    if (cacheKey) {
      var cached = cache.get(cacheKey);
      if (cached) {
        return ContentService.createTextOutput(cached).setMimeType(ContentService.MimeType.JSON);
      }
    }
    var ss = getTargetSpreadsheet_(payload.spreadsheetId);
    var sheetName = (payload.sheetName || 'Temu Products').trim();
    var sheet = ss.getSheetByName(sheetName);

    if (payload.action === 'test') {
      if (!sheet) sheet = ss.insertSheet(sheetName);
      return jsonResponse({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetUrl: ss.getUrl(),
        sheetName: sheet.getName(),
        message: 'Connected to "' + ss.getName() + '" (' + sheet.getName() + ')'
      });
    }

    if (!sheet) sheet = ss.insertSheet(sheetName);

    var columns = Array.isArray(payload.columns) ? payload.columns : [];
    var headers = columns.map(function (c) { return c.header; });
    if (sheet.getLastRow() === 0 && headers.length > 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }

    var driveFolder = null;
    var imageMode = payload.imageMode || 'drive_formula';
    var images = Array.isArray(payload.images) ? payload.images : [];
    var uploadedImages = [];

    if ((imageMode === 'drive_formula' || imageMode === 'drive_url') && images.length > 0) {
      driveFolder = getOrCreateFolder_(payload.driveFolderName || 'Temu Square Images');
    }

    var imageResultsByIndex = {};
    for (var i = 0; i < images.length; i++) {
      var img = images[i];
      var idx = img.index || (i + 1);
      var result = { index: idx, originalUrl: img.originalUrl || '' };

      if ((imageMode === 'drive_formula' || imageMode === 'drive_url') && img.base64 && driveFolder) {
        var bytes = Utilities.base64Decode(img.base64);
        var mimeType = img.mimeType || 'image/jpeg';
        var ext = mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
        var fileName = sanitizeFileName_(img.fileName || ('temu-square-' + Date.now() + '-' + idx + '.' + ext));
        var blob = Utilities.newBlob(bytes, mimeType, fileName);
        var file = driveFolder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        result.driveUrl = 'https://lh3.googleusercontent.com/d/' + file.getId();
        result.driveFileUrl = file.getUrl();
      } else if (imageMode === 'cell_image_dataurl' && img.base64) {
        result.dataUrl = 'data:' + (img.mimeType || 'image/jpeg') + ';base64,' + img.base64;
      }

      imageResultsByIndex[idx] = result;
      uploadedImages.push(result);
    }

    var nextRow = Math.max(sheet.getLastRow() + 1, 2);
    var rowValues = [];
    var cellImageJobs = [];
    var hasImageColumn = false;

    for (var c = 0; c < columns.length; c++) {
      var col = columns[c];
      var key = col.key;
      if (key.indexOf('image_') === 0) {
        hasImageColumn = true;
        var imgIndex = parseInt(key.replace('image_', ''), 10);
        var imgRes = imageResultsByIndex[imgIndex];
        if (!imgRes) {
          rowValues.push('');
        } else if (imageMode === 'drive_formula' && imgRes.driveUrl) {
          rowValues.push('=IMAGE("' + imgRes.driveUrl + '", 1)');
        } else if (imageMode === 'drive_url' && imgRes.driveUrl) {
          rowValues.push(imgRes.driveUrl);
        } else if (imageMode === 'cell_image_dataurl' && imgRes.dataUrl) {
          rowValues.push('');
          cellImageJobs.push({ colIndex: c + 1, dataUrl: imgRes.dataUrl, alt: payload.title || 'Temu Product' });
        } else if (imageMode === 'original_formula' && imgRes.originalUrl) {
          rowValues.push('=IMAGE("' + imgRes.originalUrl + '", 1)');
        } else {
          rowValues.push(imgRes.originalUrl || '');
        }
        if (imageMode === 'drive_formula' || imageMode === 'cell_image_dataurl' || imageMode === 'original_formula') {
          if (sheet.getColumnWidth(c + 1) < 120) sheet.setColumnWidth(c + 1, 120);
        }
      } else {
        rowValues.push(payload.fields && payload.fields[key] !== undefined ? payload.fields[key] : '');
      }
    }

    if (rowValues.length > 0) {
      sheet.getRange(nextRow, 1, 1, rowValues.length).setValues([rowValues]);
    }
    for (var j = 0; j < cellImageJobs.length; j++) {
      var job = cellImageJobs[j];
      try {
        var cellImage = SpreadsheetApp.newCellImage().setSourceUrl(job.dataUrl).setAltTextTitle(job.alt).build();
        sheet.getRange(nextRow, job.colIndex).setValue(cellImage);
      } catch (imgErr) {
        sheet.getRange(nextRow, job.colIndex).setValue('Image too large: ' + imgErr.message);
      }
    }
    if (hasImageColumn && (imageMode === 'drive_formula' || imageMode === 'cell_image_dataurl' || imageMode === 'original_formula')) {
      sheet.setRowHeight(nextRow, 120);
    }

    var responseObj = {
      ok: true,
      rowNumber: nextRow,
      spreadsheetName: ss.getName(),
      spreadsheetUrl: ss.getUrl(),
      sheetName: sheet.getName(),
      uploadedImages: uploadedImages
    };
    var responseJson = JSON.stringify(responseObj);
    if (cacheKey) cache.put(cacheKey, responseJson, 180);
    return ContentService.createTextOutput(responseJson).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    lock.releaseLock();
  }
}

function getTargetSpreadsheet_(spreadsheetId) {
  if (spreadsheetId && String(spreadsheetId).trim()) {
    return SpreadsheetApp.openById(String(spreadsheetId).trim());
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw new Error('No active spreadsheet bound. Open Extensions -> Apps Script from your Google Sheet or enter a Spreadsheet ID.');
  return active;
}

function getOrCreateFolder_(folderName) {
  var folders = DriveApp.getFoldersByName(folderName);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
}

function sanitizeFileName_(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}`;
