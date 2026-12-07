/**
 * Google Apps Script Web App Receiver for "Temu to Google Sheets Collector"
 *
 * Setup:
 * 1. Open your Google Sheet -> Extensions -> Apps Script
 * 2. Paste this entire file into Code.gs and Save
 * 3. Click Deploy -> New deployment -> Select type: Web app
 * 4. Execute as: Me | Who has access: Anyone
 * 5. Authorize and copy the Web App URL into the extension Settings page
 */

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'Temu to Google Sheets Collector',
    status: 'ready'
  });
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

    // Deduplicate retries/double-clicks using requestId
    var cache = CacheService.getScriptCache();
    var cacheKey = payload.requestId ? ('req_' + String(payload.requestId)) : '';
    if (cacheKey) {
      var cached = cache.get(cacheKey);
      if (cached) {
        return ContentService
          .createTextOutput(cached)
          .setMimeType(ContentService.MimeType.JSON);
      }
    }

    var ss = getTargetSpreadsheet_(payload.spreadsheetId);
    var sheetName = (payload.sheetName || 'Temu Products').trim();
    var sheet = ss.getSheetByName(sheetName);

    if (payload.action === 'test') {
      if (!sheet) {
        sheet = ss.insertSheet(sheetName);
      }
      return jsonResponse({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetUrl: ss.getUrl(),
        sheetName: sheet.getName(),
        message: 'Connected to "' + ss.getName() + '" (' + sheet.getName() + ')'
      });
    }

    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }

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

        var fileId = file.getId();
        var directUrl = 'https://lh3.googleusercontent.com/d/' + fileId;
        result.driveUrl = directUrl;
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
          if (sheet.getColumnWidth(c + 1) < 120) {
            sheet.setColumnWidth(c + 1, 120);
          }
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
        var cellImage = SpreadsheetApp.newCellImage()
          .setSourceUrl(job.dataUrl)
          .setAltTextTitle(job.alt)
          .build();
        sheet.getRange(nextRow, job.colIndex).setValue(cellImage);
      } catch (imgErr) {
        sheet.getRange(nextRow, job.colIndex).setValue('Image too large for inline cell: ' + imgErr.message);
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
    if (cacheKey) {
      cache.put(cacheKey, responseJson, 180);
    }
    return ContentService
      .createTextOutput(responseJson)
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  } finally {
    lock.releaseLock();
  }
}

function getTargetSpreadsheet_(spreadsheetId) {
  if (spreadsheetId && String(spreadsheetId).trim()) {
    return SpreadsheetApp.openById(String(spreadsheetId).trim());
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('No active spreadsheet bound to this script. Please provide a Spreadsheet ID or create the script from Extensions -> Apps Script inside your Google Sheet.');
  }
  return active;
}

function getOrCreateFolder_(folderName) {
  var folders = DriveApp.getFoldersByName(folderName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(folderName);
}

function sanitizeFileName_(name) {
  return String(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
