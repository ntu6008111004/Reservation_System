var DatabaseService = (function () {
  var SHEETS = {
    bookings: ['id', 'createdAt', 'updatedAt', 'status', 'roomId', 'roomName', 'title', 'requesterName', 'requesterEmail', 'startTime', 'endTime', 'meetingType', 'meetUrl', 'calendarEventId', 'notes', 'createdBy', 'approvedBy', 'cancelledAt', 'gpsUrl', 'meetCode', 'meetSpaceName', 'meetConfigStatus', 'recordingFileId', 'recordingUrl', 'recordingSyncedAt', 'meetingSpaceId', 'conferenceRecordName', 'singletonSince', 'autoEndedAt', 'autoEndReason', 'autoEndStatus', 'attendeeEmails', 'memberId', 'requesterPhone', 'calendarId', 'meetSource', 'department', 'priority', 'recordingFolderId', 'summaryOptOut'],
    booking_index: ['key', 'bookingId', 'roomId', 'startTime', 'endTime', 'status'],
    admins: ['username', 'email', 'passwordHash', 'salt', 'role', 'active', 'mustChangePassword', 'createdAt', 'updatedAt'],
    admin_sessions: ['sessionId', 'username', 'tokenHash', 'createdAt', 'expiresAt', 'active'],
    audit_logs: ['id', 'timestamp', 'actor', 'action', 'entityType', 'entityId', 'details'],
    usage_events: ['id', 'timestamp', 'eventName', 'actor', 'metadata'],
    settings: ['key', 'value', 'description', 'updatedAt'],
    rooms: ['id', 'name', 'capacity', 'location', 'type', 'active', 'notes'],
    members: ['id', 'phone', 'phoneKey', 'fullName', 'nickName', 'department', 'email', 'source', 'assetStaffId', 'active', 'createdAt', 'updatedAt', 'lastLoginAt', 'lastDepartment', 'role', 'position', 'passwordHash', 'salt', 'passwordUpdatedAt'],
    member_sessions: ['sessionId', 'memberId', 'tokenHash', 'createdAt', 'expiresAt', 'active'],
    system_meta: ['key', 'value', 'updatedAt'],
    contacts: ['email', 'name', 'addedBy', 'createdAt', 'updatedAt', 'lastUsedAt', 'useCount'],
    meeting_notifications: ['bookingId', 'kind', 'sentAt', 'recipients', 'error'],
    meeting_summary_parts: ['key', 'bookingId', 'index', 'json', 'createdAt'],
    meeting_summaries: ['bookingId', 'status', 'attempts', 'model', 'videoFileId', 'videoSize', 'uploadUrl', 'uploadOffset', 'geminiFile', 'geminiFileUri', 'docId', 'docUrl', 'slidesId', 'slidesUrl', 'notebookUrl', 'notebookStatus', 'sourceKind', 'summaryJson', 'error', 'createdAt', 'updatedAt']
  };
  var ROW_BUFFER_THRESHOLD = 100;
  var ROW_GROWTH_SIZE = 5000;

  // Speed: one web request opens the spreadsheet once and checks each sheet's headers once.
  // Apps Script starts every request with fresh globals, so these never outlive a request.
  var openedSpreadsheet = null;
  var checkedSheets = {};
  // Read-mostly sheets read many times per request are kept for the rest of the request;
  // any write through this service drops its copy.
  var MEMO_SHEETS = { settings: true, rooms: true };
  var memoRows = {};

  function spreadsheet() {
    if (!openedSpreadsheet) openedSpreadsheet = SpreadsheetApp.openById(getSpreadsheetId());
    return openedSpreadsheet;
  }

  function ensureColumnCapacity(sheet, columns) {
    var maxColumns = sheet.getMaxColumns();
    // New Google Sheets tabs have 26 columns; wider schemas must grow the grid before getRange.
    if (maxColumns < columns) sheet.insertColumnsAfter(maxColumns, columns - maxColumns);
  }

  // A header row found correct is remembered for 6 hours (shared cache), so requests skip the check.
  // setup/repair pass force=true to check for real.
  var SCHEMA_CACHE_SECONDS = 21600;

  function schemaCacheKey(name) {
    return 'schema-ok:' + name + ':' + Utils.sha256(SHEETS[name].join('|')).slice(0, 16);
  }

  function schemaKnownGood(name) {
    try {
      return !!CacheLayer.get(schemaCacheKey(name));
    } catch (error) {
      return false;
    }
  }

  function rememberSchemaGood(name) {
    try {
      CacheLayer.put(schemaCacheKey(name), true, SCHEMA_CACHE_SECONDS);
    } catch (error) {
      // only a speed-up; ignore
    }
  }

  function ensureSheet(name, force) {
    var headers = SHEETS[name];
    if (!headers) throw new Error('Unknown sheet: ' + name);
    if (checkedSheets[name] && !force) return checkedSheets[name];
    var ss = spreadsheet();
    var found = ss.getSheetByName(name);
    if (found && !force && schemaKnownGood(name)) {
      checkedSheets[name] = found;
      return found;
    }
    var sheet = found || ss.insertSheet(name);
    ensureColumnCapacity(sheet, headers.length);
    var current = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), headers.length)).getValues()[0] : [];
    var changed = false;
    headers.forEach(function (header, index) {
      if (current[index] !== header) {
        sheet.getRange(1, index + 1).setValue(header);
        changed = true;
      }
    });
    checkedSheets[name] = sheet;
    rememberSchemaGood(name);
    // Formatting (and the slow column auto-resize) only when the header row was just written.
    if (changed) {
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8f0fe');
      sheet.autoResizeColumns(1, headers.length);
      AuditLogService.log('SYSTEM', 'SCHEMA_REPAIR', 'sheet', name, {});
    }
    return sheet;
  }

  function forget(name) {
    delete memoRows[name];
    // The page's cached starting data is built from these sheets.
    if (MEMO_SHEETS[name] && typeof invalidateBootstrapCache_ === 'function') invalidateBootstrapCache_();
  }

  function headers(name) {
    return SHEETS[name].slice();
  }

  function rowToObject(name, row) {
    var object = {};
    headers(name).forEach(function (key, index) { object[key] = row[index]; });
    return object;
  }

  function readObjects(name) {
    var sheet = ensureSheet(name);
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return [];
    return sheet.getRange(2, 1, lastRow - 1, headers(name).length).getValues()
      .filter(function (row) { return row.some(function (cell) { return cell !== ''; }); })
      .map(function (row) { return rowToObject(name, row); });
  }

  function listObjects(name) {
    if (!MEMO_SHEETS[name]) return readObjects(name);
    if (!memoRows[name]) memoRows[name] = readObjects(name);
    // Copies, so a caller changing an object cannot change the kept rows.
    return memoRows[name].map(function (item) {
      var copy = {};
      Object.keys(item).forEach(function (key) { copy[key] = item[key]; });
      return copy;
    });
  }

  function sheetCapacity(name, sheet) {
    sheet = sheet || ensureSheet(name);
    var maxRows = sheet.getMaxRows();
    var lastRow = sheet.getLastRow();
    return {
      sheet: name,
      maxRows: maxRows,
      usedRows: lastRow,
      remainingRows: maxRows - lastRow,
      threshold: ROW_BUFFER_THRESHOLD,
      growthSize: ROW_GROWTH_SIZE
    };
  }

  function ensureRowCapacity(name, sheet) {
    var capacity = sheetCapacity(name, sheet);
    if (capacity.remainingRows <= ROW_BUFFER_THRESHOLD) {
      sheet.insertRowsAfter(capacity.maxRows, ROW_GROWTH_SIZE);
      capacity.expanded = true;
      capacity.addedRows = ROW_GROWTH_SIZE;
      capacity.maxRows += ROW_GROWTH_SIZE;
      capacity.remainingRows += ROW_GROWTH_SIZE;
    } else {
      capacity.expanded = false;
      capacity.addedRows = 0;
    }
    return capacity;
  }

  function sheetCapacityReport() {
    return Object.keys(SHEETS).map(function (name) {
      return sheetCapacity(name);
    });
  }

  // Public form text must never become a live formula (e.g. =IMPORTXML(...) could leak sheet data);
  // the leading apostrophe makes Sheets store it as plain text and is not returned on read.
  function toCellValue(value) {
    if (value === undefined) return '';
    return typeof value === 'string' && /^[=+\-@']/.test(value) ? "'" + value : value;
  }

  function appendObject(name, object) {
    forget(name);
    var sheet = ensureSheet(name);
    ensureRowCapacity(name, sheet);
    var row = headers(name).map(function (key) { return toCellValue(object[key]); });
    sheet.appendRow(row);
    return object;
  }

  function clearObjects(name) {
    forget(name);
    var sheet = ensureSheet(name);
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) sheet.deleteRows(2, lastRow - 1);
    return { sheet: name, clearedRows: Math.max(lastRow - 1, 0) };
  }

  // Reads the key column in one call and the matching row in one call (not cell by cell).
  function upsertByKey(name, keyField, keyValue, object) {
    forget(name);
    var sheet = ensureSheet(name);
    var allHeaders = headers(name);
    var keyIndex = allHeaders.indexOf(keyField);
    if (keyIndex === -1) throw new Error('Unknown key field: ' + keyField);
    var lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      var keys = sheet.getRange(2, keyIndex + 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < keys.length; i++) {
        if (String(keys[i][0]) !== String(keyValue)) continue;
        var rowRange = sheet.getRange(i + 2, 1, 1, allHeaders.length);
        var existing = rowRange.getValues()[0];
        var row = allHeaders.map(function (key, index) { return toCellValue(object[key] === undefined ? existing[index] : object[key]); });
        rowRange.setValues([row]);
        return object;
      }
    }
    return appendObject(name, object);
  }

  // Deletes the first row whose key matches; true when a row was removed.
  function deleteByKey(name, keyField, keyValue) {
    forget(name);
    var sheet = ensureSheet(name);
    var keyIndex = headers(name).indexOf(keyField);
    if (keyIndex === -1) throw new Error('Unknown key field: ' + keyField);
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return false;
    var keys = sheet.getRange(2, keyIndex + 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0]) === String(keyValue)) {
        sheet.deleteRows(i + 2, 1);
        return true;
      }
    }
    return false;
  }

  // The newest rows of an append-only sheet (audit_logs) without reading the whole sheet.
  function listLatestObjects(name, count) {
    var sheet = ensureSheet(name);
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return [];
    var rowsWanted = Math.min(Math.max(Number(count) || 1, 1), lastRow - 1);
    return sheet.getRange(lastRow - rowsWanted + 1, 1, rowsWanted, headers(name).length).getValues()
      .filter(function (row) { return row.some(function (cell) { return cell !== ''; }); })
      .map(function (row) { return rowToObject(name, row); });
  }

  // Several rows of one sheet by key with ONE read of the key column (upsertByKey reads it per row).
  // updates: { keyValue: { field: value } }; fields not given keep their value. Returns keys not found.
  function updateByKeys(name, keyField, updates) {
    forget(name);
    var sheet = ensureSheet(name);
    var allHeaders = headers(name);
    var keyIndex = allHeaders.indexOf(keyField);
    if (keyIndex === -1) throw new Error('Unknown key field: ' + keyField);
    var pending = {};
    Object.keys(updates || {}).forEach(function (key) { pending[String(key)] = updates[key]; });
    var lastRow = sheet.getLastRow();
    if (lastRow >= 2 && Object.keys(pending).length) {
      var keys = sheet.getRange(2, keyIndex + 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < keys.length; i++) {
        var key = String(keys[i][0]);
        if (!pending[key]) continue;
        var object = pending[key];
        var rowRange = sheet.getRange(i + 2, 1, 1, allHeaders.length);
        var existing = rowRange.getValues()[0];
        rowRange.setValues([allHeaders.map(function (field, index) { return toCellValue(object[field] === undefined ? existing[index] : object[field]); })]);
        delete pending[key];
      }
    }
    return Object.keys(pending);
  }

  function findByKey(name, keyField, keyValue) {
    return listObjects(name).filter(function (item) { return String(item[keyField]) === String(keyValue); })[0] || null;
  }

  return {
    SHEETS: SHEETS,
    spreadsheet: spreadsheet,
    ensureSheet: ensureSheet,
    headers: headers,
    listObjects: listObjects,
    appendObject: appendObject,
    clearObjects: clearObjects,
    sheetCapacity: sheetCapacity,
    ensureRowCapacity: ensureRowCapacity,
    sheetCapacityReport: sheetCapacityReport,
    upsertByKey: upsertByKey,
    deleteByKey: deleteByKey,
    listLatestObjects: listLatestObjects,
    updateByKeys: updateByKeys,
    findByKey: findByKey
  };
})();
