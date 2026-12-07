import { buildActiveColumns } from './config.js';

function validateAppsScriptUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) {
    throw new Error('Google Apps Script Web App URL is not configured.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Apps Script Web App URL format.');
  }
  if (
    parsed.protocol !== 'https:' ||
    (!parsed.hostname.endsWith('script.google.com') && !parsed.hostname.endsWith('script.googleusercontent.com'))
  ) {
    throw new Error('Apps Script URL must be an https://script.google.com/... Web App URL.');
  }
  return trimmed;
}

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function postToAppsScriptOnce(validUrl, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28000);
  let response;
  try {
    response = await fetch(validUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    const err = new Error(`Apps Script HTTP ${response.status}: ${text.slice(0, 180)}`);
    err.retryable = isRetryableStatus(response.status);
    throw err;
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (/<html|<!doctype/i.test(text)) {
      throw new Error(
        'Apps Script returned an HTML login/error page instead of JSON. Ensure deployment "Execute as" is "Me" and "Who has access" is "Anyone".'
      );
    }
    const err = new Error(`Unexpected response from Apps Script: ${text.slice(0, 180)}`);
    err.retryable = true;
    throw err;
  }

  if (!data.ok) {
    const err = new Error(data.error || 'Apps Script reported an unknown error.');
    err.retryable = /busy|timeout|try again/i.test(err.message);
    throw err;
  }
  return data;
}

async function postToAppsScript(url, payload) {
  const validUrl = validateAppsScriptUrl(url);
  const maxAttempts = 2;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await postToAppsScriptOnce(validUrl, payload);
    } catch (err) {
      lastError = err;
      const isNetworkOrAbort = err instanceof TypeError || err?.name === 'AbortError';
      const shouldRetry = attempt < maxAttempts && (isNetworkOrAbort || err?.retryable);
      if (!shouldRetry) throw err;
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastError;
}

function buildRowValuesForSheetsApi(columns, fields, squareImages, imageMode) {
  const byIndex = new Map();
  for (const img of squareImages) {
    if (img.ok) byIndex.set(img.index, img);
  }

  return columns.map((col) => {
    if (col.key.startsWith('image_')) {
      const idx = parseInt(col.key.replace('image_', ''), 10);
      const img = byIndex.get(idx);
      if (!img) return '';
      const src = img.rawUrl || img.originalUrl || '';
      if (!src) return '';
      return imageMode === 'original_url' ? src : `=IMAGE("${src}", 1)`;
    }
    return fields[col.key] ?? '';
  });
}

async function callSheetsApi(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || `Sheets API HTTP ${response.status}`;
    throw new Error(msg);
  }
  return data;
}

export async function testGoogleSheetConnection(settings) {
  if (settings.connectionMode === 'sheets_api') {
    const id = String(settings.spreadsheetId || '').trim();
    const token = String(settings.sheetsApiToken || '').trim();
    if (!id || !token) {
      throw new Error('Enter both Spreadsheet ID and OAuth Access Token.');
    }
    const meta = await callSheetsApi(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=properties.title,spreadsheetUrl,sheets.properties.title`,
      token,
      { method: 'GET' }
    );
    const title = meta?.properties?.title || 'Spreadsheet';
    const sheetName = settings.sheetName || 'Temu Products';
    return {
      ok: true,
      spreadsheetName: title,
      spreadsheetUrl: meta?.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${id}/edit`,
      sheetName,
      message: `Connected to "${title}"`
    };
  }

  return postToAppsScript(settings.appsScriptUrl, {
    action: 'test',
    spreadsheetId: settings.spreadsheetId || '',
    sheetName: settings.sheetName || 'Temu Products'
  });
}

export async function saveProductToGoogleSheet(productData, squareImages, settings, requestId = '') {
  const columns = buildActiveColumns(settings);
  const effectiveRequestId = requestId || crypto.randomUUID();
  const fields = {
    title: productData.title || '',
    sold: productData.sold || '',
    price: productData.price || '',
    productUrl: productData.productUrl || '',
    collectedAt: productData.collectedAt || new Date().toISOString()
  };

  if (settings.connectionMode === 'sheets_api') {
    const spreadsheetId = String(settings.spreadsheetId || '').trim();
    const token = String(settings.sheetsApiToken || '').trim();
    const sheetName = (settings.sheetName || 'Temu Products').trim();
    if (!spreadsheetId || !token) {
      throw new Error('Spreadsheet ID and OAuth Access Token are required for Direct Sheets API mode.');
    }

    const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
    const safeRange = `'${sheetName.replace(/'/g, "''")}'!A1:Z1`;

    // Ensure sheet tab exists
    const meta = await callSheetsApi(`${baseUrl}?fields=spreadsheetUrl,sheets.properties.title`, token);
    const hasSheet = (meta.sheets || []).some((s) => s.properties?.title === sheetName);
    if (!hasSheet) {
      await callSheetsApi(`${baseUrl}:batchUpdate`, token, {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: sheetName } } }]
        })
      });
    }

    // Write headers if row 1 is empty
    const existingHeader = await callSheetsApi(
      `${baseUrl}/values/${encodeURIComponent(safeRange)}`,
      token
    );
    if (!existingHeader.values || existingHeader.values.length === 0) {
      await callSheetsApi(
        `${baseUrl}/values/${encodeURIComponent(safeRange)}?valueInputOption=USER_ENTERED`,
        token,
        {
          method: 'PUT',
          body: JSON.stringify({ values: [columns.map((c) => c.header)] })
        }
      );
    }

    const rowValues = buildRowValuesForSheetsApi(columns, fields, squareImages, settings.imageMode);
    const appendRange = `'${sheetName.replace(/'/g, "''")}'!A1`;
    const appended = await callSheetsApi(
      `${baseUrl}/values/${encodeURIComponent(appendRange)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ values: [rowValues] })
      }
    );

    const updatedRange = appended?.updates?.updatedRange || '';
    const rowMatch = updatedRange.match(/(\d+)$/);

    return {
      ok: true,
      rowNumber: rowMatch ? parseInt(rowMatch[1], 10) : undefined,
      spreadsheetUrl: meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
      sheetName
    };
  }

  // Default: Google Apps Script Web App mode (supports uploading square no-crop images to Drive + in-cell display)
  const validImages = squareImages
    .filter((img) => img.ok)
    .map((img) => ({
      index: img.index,
      originalUrl: img.originalUrl,
      base64: img.base64,
      mimeType: img.mimeType,
      fileName: img.fileName,
      width: img.width,
      height: img.height
    }));

  return postToAppsScript(settings.appsScriptUrl, {
    action: 'append',
    requestId: effectiveRequestId,
    spreadsheetId: settings.spreadsheetId || '',
    sheetName: settings.sheetName || 'Temu Products',
    driveFolderName: settings.driveFolderName || 'Temu Square Images',
    imageMode: settings.imageMode || 'drive_formula',
    title: productData.title || '',
    columns,
    fields,
    images: validImages
  });
}
