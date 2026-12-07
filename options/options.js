import {
  DEFAULT_SETTINGS,
  DEFAULT_COLUMNS,
  APPS_SCRIPT_CODE,
  getSettings,
  saveSettings,
  getHistory,
  clearHistory
} from '../shared/config.js';

const form = document.getElementById('settings-form');
const modeAppsScriptRadio = document.getElementById('mode-apps-script');
const modeSheetsApiRadio = document.getElementById('mode-sheets-api');
const appsScriptSection = document.getElementById('apps-script-section');
const sheetsApiSection = document.getElementById('sheets-api-section');

const appsScriptUrlInput = document.getElementById('appsScriptUrl');
const sheetsApiTokenInput = document.getElementById('sheetsApiToken');
const toggleTokenBtn = document.getElementById('toggle-token-btn');
const spreadsheetIdInput = document.getElementById('spreadsheetId');
const spreadsheetReqMark = document.getElementById('spreadsheet-req-mark');
const sheetNameInput = document.getElementById('sheetName');

const imageCountInput = document.getElementById('imageCount');
const squareSizeSelect = document.getElementById('squareSize');
const squareBackgroundSelect = document.getElementById('squareBackground');
const imageFormatSelect = document.getElementById('imageFormat');
const imageModeSelect = document.getElementById('imageMode');
const driveFolderNameInput = document.getElementById('driveFolderName');
const imageHeaderPrefixInput = document.getElementById('imageHeaderPrefix');

const autoCollectCheckbox = document.getElementById('autoCollectOnOpen');
const autoSaveCheckbox = document.getElementById('autoSaveOnCollect');
const autoDownloadCheckbox = document.getElementById('autoDownloadImages');

const columnsList = document.getElementById('columns-list');
const copyScriptBtn = document.getElementById('copy-script-btn');
const testConnBtn = document.getElementById('test-conn-btn');
const testConnStatus = document.getElementById('test-conn-status');
const saveToast = document.getElementById('save-toast');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const resetDefaultsBtn = document.getElementById('reset-defaults-btn');
const historyList = document.getElementById('history-list');
const clearHistoryBtn = document.getElementById('clear-history-btn');

// Accessible ARIA sync for :user-invalid (from modern-web-guidance)
const linkError = (el, shown) => {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
};

const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.classList.add('visually-hidden');
document.body.append(announcer);
let announceTimer;
let announcedField;

const spokenText = (node) => {
  const copy = node.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => n.replaceWith(`${n.getAttribute('aria-label')}: `));
  return copy.textContent.replace(/\s+/g, ' ').trim();
};

const announceError = (el) => {
  const error = document.getElementById(el.dataset.error);
  if (!error) return;
  const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
  clearTimeout(announceTimer);
  announcer.textContent = '';
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent = label + spokenText(error);
  }, 500);
};

const flagged = new WeakSet();
const announced = new WeakSet();
const syncAria = (el, announce = false) => {
  if (!el.matches?.('input, select, textarea')) return;
  const invalid = el.matches(':user-invalid');
  if (invalid) {
    if (announce && !announced.has(el)) {
      announceError(el);
      announced.add(el);
    }
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    flagged.add(el);
  } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    flagged.delete(el);
    announced.delete(el);
    if (announcedField === el) {
      clearTimeout(announceTimer);
      announcer.textContent = '';
    }
  }
};

function setupValidationSync() {
  form.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));
  form.addEventListener('blur', (e) => syncAria(e.target, true), true);
  form.addEventListener('input', (e) => {
    if (e.target.hasAttribute('aria-invalid')) syncAria(e.target);
  });
  form.addEventListener('change', (e) => syncAria(e.target, true), true);
  form.addEventListener('invalid', (e) => {
    announced.add(e.target);
    syncAria(e.target);
  }, true);
}

function updateModeVisibility() {
  const isSheetsApi = modeSheetsApiRadio.checked;
  appsScriptSection.hidden = isSheetsApi;
  sheetsApiSection.hidden = !isSheetsApi;

  appsScriptUrlInput.required = !isSheetsApi;
  sheetsApiTokenInput.required = isSheetsApi;
  spreadsheetIdInput.required = isSheetsApi;
  spreadsheetReqMark.hidden = !isSheetsApi;

  if (isSheetsApi) {
    appsScriptUrlInput.setCustomValidity('');
  }
  syncAria(appsScriptUrlInput);
  syncAria(sheetsApiTokenInput);
  syncAria(spreadsheetIdInput);
}

function renderColumns(columns) {
  columnsList.textContent = '';
  for (const col of columns) {
    const row = document.createElement('div');
    row.className = 'column-row';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `col-enabled-${col.key}`;
    checkbox.checked = Boolean(col.enabled);
    checkbox.dataset.key = col.key;
    checkbox.setAttribute('aria-label', `Include ${col.key} column`);

    const keyLabel = document.createElement('span');
    keyLabel.className = 'column-key';
    keyLabel.textContent = col.key;

    const headerInput = document.createElement('input');
    headerInput.type = 'text';
    headerInput.id = `col-header-${col.key}`;
    headerInput.value = col.header || col.key;
    headerInput.dataset.key = col.key;
    headerInput.setAttribute('aria-label', `Header name for ${col.key}`);
    headerInput.required = true;

    row.append(checkbox, keyLabel, headerInput);
    columnsList.appendChild(row);
  }
}

function populateForm(settings) {
  if (settings.connectionMode === 'sheets_api') {
    modeSheetsApiRadio.checked = true;
  } else {
    modeAppsScriptRadio.checked = true;
  }

  appsScriptUrlInput.value = settings.appsScriptUrl || '';
  sheetsApiTokenInput.value = settings.sheetsApiToken || '';
  spreadsheetIdInput.value = settings.spreadsheetId || '';
  sheetNameInput.value = settings.sheetName || 'Temu Products';

  imageCountInput.value = String(settings.imageCount || 4);
  squareSizeSelect.value = String(settings.squareSize || 800);
  squareBackgroundSelect.value = settings.squareBackground || '#ffffff';
  imageFormatSelect.value = settings.imageFormat || 'image/jpeg';
  imageModeSelect.value = settings.imageMode || 'drive_formula';
  driveFolderNameInput.value = settings.driveFolderName || 'Temu Square Images';
  imageHeaderPrefixInput.value = settings.imageHeaderPrefix || 'Square Image';

  autoCollectCheckbox.checked = Boolean(settings.autoCollectOnOpen);
  autoSaveCheckbox.checked = Boolean(settings.autoSaveOnCollect);
  autoDownloadCheckbox.checked = Boolean(settings.autoDownloadImages);

  renderColumns(settings.columns || DEFAULT_COLUMNS);
  updateModeVisibility();
}

function collectFormSettings() {
  const columns = DEFAULT_COLUMNS.map((def) => {
    const enabledEl = document.getElementById(`col-enabled-${def.key}`);
    const headerEl = document.getElementById(`col-header-${def.key}`);
    return {
      key: def.key,
      enabled: enabledEl ? enabledEl.checked : def.enabled,
      header: headerEl ? headerEl.value.trim() || def.header : def.header
    };
  });

  return {
    connectionMode: modeSheetsApiRadio.checked ? 'sheets_api' : 'apps_script',
    appsScriptUrl: appsScriptUrlInput.value.trim(),
    sheetsApiToken: sheetsApiTokenInput.value.trim(),
    spreadsheetId: spreadsheetIdInput.value.trim(),
    sheetName: sheetNameInput.value.trim() || 'Temu Products',
    imageCount: parseInt(imageCountInput.value, 10) || 4,
    squareSize: parseInt(squareSizeSelect.value, 10) || 800,
    squareBackground: squareBackgroundSelect.value,
    imageFormat: imageFormatSelect.value,
    imageMode: imageModeSelect.value,
    driveFolderName: driveFolderNameInput.value.trim() || 'Temu Square Images',
    imageHeaderPrefix: imageHeaderPrefixInput.value.trim() || 'Square Image',
    autoCollectOnOpen: autoCollectCheckbox.checked,
    autoSaveOnCollect: autoSaveCheckbox.checked,
    autoDownloadImages: autoDownloadCheckbox.checked,
    columns
  };
}

function showToast(msg) {
  saveToast.textContent = msg;
  saveToast.hidden = false;
  setTimeout(() => {
    saveToast.hidden = true;
  }, 3500);
}

async function renderHistory() {
  const items = await getHistory();
  historyList.textContent = '';

  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-history';
    empty.textContent = 'No products collected yet.';
    historyList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'history-item';

    const info = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.textContent = item.title || 'Untitled product';

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    const time = item.savedAt ? new Date(item.savedAt).toLocaleString() : '';
    const details = [
      item.price || '-',
      item.sold || '-',
      `${item.imageCount || 0} sq imgs`,
      item.rowNumber ? `Row ${item.rowNumber}` : null,
      time
    ].filter(Boolean).join(' · ');
    meta.textContent = item.error ? `${details} — Error: ${item.error}` : details;

    info.append(titleEl, meta);

    const badge = document.createElement('span');
    badge.className = `history-badge ${item.status === 'saved' ? 'saved' : 'failed'}`;
    badge.textContent = item.status === 'saved' ? 'Saved' : 'Failed';

    row.append(info, badge);
    historyList.appendChild(row);
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const settings = await getSettings();
  populateForm(settings);
  setupValidationSync();
  await renderHistory();

  modeAppsScriptRadio.addEventListener('change', updateModeVisibility);
  modeSheetsApiRadio.addEventListener('change', updateModeVisibility);

  toggleTokenBtn.addEventListener('click', () => {
    const shown = sheetsApiTokenInput.type === 'text';
    sheetsApiTokenInput.type = shown ? 'password' : 'text';
    toggleTokenBtn.setAttribute('aria-pressed', String(!shown));
    toggleTokenBtn.textContent = shown ? 'Show' : 'Hide';
  });

  copyScriptBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(APPS_SCRIPT_CODE);
    const prev = copyScriptBtn.textContent;
    copyScriptBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyScriptBtn.textContent = prev;
    }, 2000);
  });

  testConnBtn.addEventListener('click', async () => {
    testConnStatus.className = 'test-status';
    testConnStatus.textContent = 'Testing connection...';
    testConnBtn.disabled = true;

    try {
      const candidate = collectFormSettings();
      const response = await chrome.runtime.sendMessage({
        type: 'TEST_SHEET_CONNECTION',
        settings: candidate
      });
      if (!response?.ok) {
        throw new Error(response?.error || 'Connection test failed');
      }
      testConnStatus.className = 'test-status ok';
      testConnStatus.textContent = response.result.message || 'Connected!';
    } catch (err) {
      testConnStatus.className = 'test-status err';
      testConnStatus.textContent = err?.message || 'Connection failed';
    } finally {
      testConnBtn.disabled = false;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.checkValidity()) {
      const firstInvalid = form.querySelector(':invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    saveSettingsBtn.disabled = true;
    try {
      const next = collectFormSettings();
      await saveSettings(next);
      showToast('Configuration saved!');
    } finally {
      saveSettingsBtn.disabled = false;
    }
  });

  resetDefaultsBtn.addEventListener('click', async () => {
    const saved = await saveSettings(DEFAULT_SETTINGS);
    populateForm(saved);
    showToast('Reset to defaults');
  });

  clearHistoryBtn.addEventListener('click', async () => {
    await clearHistory();
    await renderHistory();
  });
});
