/**
 * บริการ Google Apps Script จำลองสำหรับรันโค้ด .gs บน Node
 * เลียนแบบพฤติกรรมที่โค้ดพึ่งพาจริง เช่น
 *   - Google Sheets แปลง 'true'/'false' และตัวเลขที่เขียนเป็นข้อความให้เป็น boolean/number
 *   - getRange นอกขนาดชีตต้อง throw เหมือนของจริง (ชีตใหม่มี 1000 แถว 26 คอลัมน์)
 *   - Calendar.Events คืนลิงก์ Meet และรายชื่อผู้เข้าร่วมกลับมาเหมือน API จริง
 * ทุกการเรียกบริการภายนอกถูกบันทึกไว้ใน state.calls เพื่อให้เทสต์ตรวจสอบได้
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const OUT_OF_BOUNDS = 'Exception: The coordinates of the range are outside the dimensions of the sheet.';

let state;

function reset() {
  state = {
    uuidSeq: 0,
    spreadsheets: {},
    spreadsheetSeq: 0,
    scriptProperties: {},
    cache: {},
    lockBusy: false,
    calendarEvents: {},
    calendarSeq: 0,
    calendarExists: true,
    triggers: [],
    driveFolders: {},
    driveFiles: {},
    driveSeq: 0,
    mails: [],
    sleeps: [],
    formulaWrites: [],
    calls: [],
    failures: {},
    urlFetchHandler: null,
    oauthToken: 'test-oauth-token',
    // The Google account the code runs as (web app deployer or trigger owner).
    currentUser: 'system@example.com',
    userProperties: {}
  };
  return state;
}

reset();

function record(name, args) {
  state.calls.push({ name: name, args: args });
  const failure = state.failures[name];
  if (failure && failure.length) {
    const next = failure.shift();
    throw typeof next === 'string' ? new Error(next) : next;
  }
}

/** ทำให้การเรียกบริการชื่อนั้นครั้งถัดไปล้มเหลว เช่น failNext('Calendar.Events.insert', 'quota') */
function failNext(name, error) {
  state.failures[name] = state.failures[name] || [];
  state.failures[name].push(error || new Error(name + ' failed'));
}

function callsOf(name) {
  return state.calls.filter((call) => call.name === name);
}

/* ---------------------------- Google Sheets ---------------------------- */

/** ค่าที่ Google Sheets จะเก็บจริงเมื่อเขียนผ่าน setValue(s)/appendRow */
function coerceCell(value) {
  if (typeof value !== 'string') return value;
  if (value.charAt(0) === "'") return value.slice(1);
  if (/^[=+\-@]/.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value.trim())) {
    state.formulaWrites.push(value);
    return value;
  }
  const trimmed = value.trim();
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
  // Sheets also turns "0812345678" into 812345678 — phone numbers lose their leading zero.
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return value;
}

function displayValue(value) {
  if (value === true) return 'TRUE';
  if (value === false) return 'FALSE';
  if (value === null || value === undefined) return '';
  return String(value);
}

class FakeRange {
  constructor(sheet, row, column, numRows, numColumns) {
    this.sheet = sheet;
    this.row = row;
    this.column = column;
    this.numRows = numRows;
    this.numColumns = numColumns;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numColumns; c++) line.push(this.sheet.cell(this.row + r, this.column + c));
      out.push(line);
    }
    return out;
  }

  getDisplayValues() {
    return this.getValues().map((line) => line.map(displayValue));
  }

  getValue() {
    return this.sheet.cell(this.row, this.column);
  }

  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.numRows) {
      throw new Error('The number of rows in the data does not match the number of rows in the range. The data has ' + (values ? values.length : 0) + ' but the range has ' + this.numRows + '.');
    }
    values.forEach((line, r) => {
      if (line.length !== this.numColumns) {
        throw new Error('The number of columns in the data does not match the number of columns in the range. The data has ' + line.length + ' but the range has ' + this.numColumns + '.');
      }
      line.forEach((value, c) => this.sheet.setCell(this.row + r, this.column + c, value));
    });
    return this;
  }

  setValue(value) {
    this.sheet.setCell(this.row, this.column, value);
    return this;
  }

  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numColumns; c++) this.sheet.setCell(this.row + r, this.column + c, '');
    }
    return this;
  }

  setFontWeight() { return this; }
  setBackground() { return this; }
}

class FakeSheet {
  constructor(name, maxRows, maxColumns) {
    this.name = name;
    this.rows = [];
    this.maxRows = maxRows || 1000;
    this.maxColumns = maxColumns || 26;
    this.frozenRows = 0;
  }

  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxColumns; }

  cell(row, column) {
    const line = this.rows[row - 1];
    const value = line ? line[column - 1] : undefined;
    return value === undefined || value === null ? '' : value;
  }

  setCell(row, column, value) {
    while (this.rows.length < row) this.rows.push([]);
    const line = this.rows[row - 1];
    while (line.length < column) line.push('');
    line[column - 1] = value === undefined || value === null ? '' : coerceCell(value);
  }

  getLastRow() {
    for (let r = this.rows.length; r >= 1; r--) {
      if ((this.rows[r - 1] || []).some((value) => value !== '' && value !== undefined && value !== null)) return r;
    }
    return 0;
  }

  getLastColumn() {
    let last = 0;
    this.rows.forEach((line) => {
      for (let c = line.length; c >= 1; c--) {
        if (line[c - 1] !== '' && line[c - 1] !== undefined && line[c - 1] !== null) {
          last = Math.max(last, c);
          break;
        }
      }
    });
    return last;
  }

  getRange(row, column, numRows, numColumns) {
    numRows = numRows === undefined ? 1 : numRows;
    numColumns = numColumns === undefined ? 1 : numColumns;
    if (numRows < 1) throw new Error('The number of rows in the range must be at least 1.');
    if (numColumns < 1) throw new Error('The number of columns in the range must be at least 1.');
    if (row < 1 || column < 1 || row + numRows - 1 > this.maxRows || column + numColumns - 1 > this.maxColumns) {
      throw new Error(OUT_OF_BOUNDS);
    }
    return new FakeRange(this, row, column, numRows, numColumns);
  }

  appendRow(values) {
    if (values.length > this.maxColumns) throw new Error(OUT_OF_BOUNDS);
    const row = this.getLastRow() + 1;
    if (row > this.maxRows) this.maxRows = row;
    values.forEach((value, index) => this.setCell(row, index + 1, value));
    return this;
  }

  insertRowsAfter(afterPosition, howMany) {
    this.maxRows += howMany;
    return this;
  }

  insertColumnsAfter(afterPosition, howMany) {
    this.maxColumns += howMany;
    return this;
  }

  deleteRows(rowPosition, howMany) {
    this.rows.splice(rowPosition - 1, howMany);
    this.maxRows -= howMany;
    return this;
  }

  /** Sheet.copyTo(spreadsheet): a full copy named "Copy of <name>" (used for backups). */
  copyTo(spreadsheet) {
    record('Sheet.copyTo', [this.name]);
    const copy = new FakeSheet('Copy of ' + this.name, this.maxRows, this.maxColumns);
    copy.rows = this.rows.map((line) => line.slice());
    copy.parent = spreadsheet;
    spreadsheet.sheets[copy.name] = copy;
    return copy;
  }

  setName(name) {
    if (this.parent) {
      delete this.parent.sheets[this.name];
      this.parent.sheets[name] = this;
    }
    this.name = name;
    return this;
  }

  setFrozenRows(rows) { this.frozenRows = rows; return this; }
  autoResizeColumns() { return this; }

  /** ข้อมูลทั้งหมดเป็น object ตามหัวตาราง (ใช้ตรวจผลในเทสต์) */
  objects() {
    const headers = (this.rows[0] || []).slice();
    return this.rows.slice(1)
      .filter((line) => line.some((value) => value !== ''))
      .map((line) => {
        const object = {};
        headers.forEach((header, index) => { object[header] = line[index] === undefined ? '' : line[index]; });
        return object;
      });
  }
}

class FakeSpreadsheet {
  constructor(id, name) {
    this.id = id;
    this.name = name;
    this.sheets = {};
  }

  getId() { return this.id; }
  getName() { return this.name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id + '/edit'; }
  getSheetByName(name) { return this.sheets[name] || null; }
  getSheets() { return Object.keys(this.sheets).map((key) => this.sheets[key]); }

  insertSheet(name) {
    if (this.sheets[name]) throw new Error('A sheet with the name "' + name + '" already exists.');
    this.sheets[name] = new FakeSheet(name);
    this.sheets[name].parent = this;
    return this.sheets[name];
  }
}

const SpreadsheetApp = {
  openById(id) {
    record('SpreadsheetApp.openById', [id]);
    const ss = state.spreadsheets[id];
    if (!ss) throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
    return ss;
  },
  create(name) {
    record('SpreadsheetApp.create', [name]);
    state.spreadsheetSeq += 1;
    const id = 'sheet-' + state.spreadsheetSeq;
    state.spreadsheets[id] = new FakeSpreadsheet(id, name);
    return state.spreadsheets[id];
  }
};

/* ------------------------ Properties / Cache / Lock ------------------------ */

const scriptProperties = {
  getProperty(key) {
    return Object.prototype.hasOwnProperty.call(state.scriptProperties, key) ? state.scriptProperties[key] : null;
  },
  setProperty(key, value) {
    state.scriptProperties[key] = String(value);
    return scriptProperties;
  },
  getProperties() {
    return Object.assign({}, state.scriptProperties);
  },
  deleteProperty(key) {
    delete state.scriptProperties[key];
    return scriptProperties;
  }
};

/** User properties belong to the account the code runs as, like the real service. */
function userPropertiesStore() {
  const user = state.currentUser;
  state.userProperties[user] = state.userProperties[user] || {};
  const values = state.userProperties[user];
  const store = {
    getProperty(key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null; },
    setProperty(key, value) { values[key] = String(value); return store; },
    deleteProperty(key) { delete values[key]; return store; }
  };
  return store;
}

const PropertiesService = {
  getScriptProperties() { return scriptProperties; },
  getUserProperties() { return userPropertiesStore(); }
};

const scriptCache = {
  get(key) {
    record('CacheService.get', [key]);
    return Object.prototype.hasOwnProperty.call(state.cache, key) ? state.cache[key] : null;
  },
  put(key, value, seconds) {
    record('CacheService.put', [key, seconds]);
    if (String(value).length > 100 * 1024) throw new Error('Argument too large: value');
    state.cache[key] = String(value);
  },
  remove(key) {
    record('CacheService.remove', [key]);
    delete state.cache[key];
  }
};

const CacheService = {
  getScriptCache() { return scriptCache; }
};

const LockService = {
  /** Separate from the script lock, like the real per-user lock (state.userLockBusy). */
  getUserLock() {
    return {
      tryLock(ms) {
        record('LockService.userTryLock', [ms]);
        return !state.userLockBusy;
      },
      releaseLock() {
        record('LockService.userReleaseLock', []);
      }
    };
  },
  getScriptLock() {
    return {
      waitLock(ms) {
        record('LockService.waitLock', [ms]);
        if (state.lockBusy) throw new Error('Lock timeout: another process was holding the lock for too long.');
      },
      tryLock(ms) {
        record('LockService.tryLock', [ms]);
        return !state.lockBusy;
      },
      releaseLock() {
        record('LockService.releaseLock', []);
      }
    };
  }
};

/* -------------------------------- Utilities -------------------------------- */

function pad(value, size) {
  return String(value).padStart(size || 2, '0');
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const map = {};
  parts.forEach((part) => { map[part.type] = part.value; });
  return map;
}

const Utilities = {
  DigestAlgorithm: { SHA_256: 'SHA_256' },
  Charset: { UTF_8: 'UTF_8' },
  newBlob(data) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    return { getBytes: () => bytes, getDataAsString: () => bytes.toString('utf8') };
  },
  base64Encode(bytes) {
    return Buffer.from(bytes).toString('base64');
  },
  getUuid() {
    state.uuidSeq += 1;
    return '00000000-0000-4000-8000-' + pad(state.uuidSeq, 12);
  },
  computeDigest(algorithm, value) {
    if (algorithm !== 'SHA_256') throw new Error('Unsupported digest ' + algorithm);
    return Array.from(crypto.createHash('sha256').update(String(value), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b));
  },
  formatDate(date, timeZone, pattern) {
    const p = zonedParts(date, timeZone);
    return pattern
      .replace('yyyy', p.year)
      .replace('MM', p.month)
      .replace('dd', p.day)
      .replace('HH', p.hour)
      .replace('mm', p.minute)
      .replace('ss', p.second);
  },
  sleep(ms) {
    state.sleeps.push(ms);
  }
};

/* ------------------------------ Calendar / Meet ------------------------------ */

function meetCodeFor(seq) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const pick = (n, len) => Array.from({ length: len }, (_, i) => letters[(n * 7 + i * 3) % 26]).join('');
  return pick(seq, 3) + '-' + pick(seq + 1, 4) + '-' + pick(seq + 2, 3);
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalizeAttendees(list) {
  return (list || []).map((attendee) => Object.assign({ responseStatus: 'needsAction' }, attendee));
}

/** Calendar ID as the API resolves it: 'primary' is the calendar of the account the code runs as. */
function resolveCalendarId(calendarId) {
  return calendarId === 'primary' ? state.currentUser : calendarId;
}

function attachedMeetUrl(conferenceData) {
  const points = conferenceData && conferenceData.conferenceSolution ? conferenceData.entryPoints || [] : [];
  const video = points.filter((point) => point.entryPointType === 'video')[0];
  return video ? video.uri : '';
}

const Calendar = {
  Calendars: {
    get(calendarId) {
      record('Calendar.Calendars.get', [calendarId]);
      const id = resolveCalendarId(calendarId);
      return { id: id, summary: id, timeZone: 'Asia/Bangkok' };
    }
  },
  Events: {
    insert(resource, calendarId, optionalArgs) {
      record('Calendar.Events.insert', [cloneJson(resource), calendarId, cloneJson(optionalArgs)]);
      state.calendarSeq += 1;
      const id = 'event-' + state.calendarSeq;
      const conferenceData = resource.conferenceData || {};
      const conferenceVersion = !!(optionalArgs && optionalArgs.conferenceDataVersion === 1);
      const wantsMeet = !!conferenceData.createRequest && conferenceVersion;
      const attached = conferenceVersion ? attachedMeetUrl(conferenceData) : '';
      const meetUrl = attached || (wantsMeet && !state.calendarNoMeet ? 'https://meet.google.com/' + meetCodeFor(state.calendarSeq) : '');
      const organizer = resolveCalendarId(calendarId);
      const event = Object.assign(cloneJson(resource), {
        id: id,
        status: 'confirmed',
        calendarId: organizer,
        organizer: { email: organizer, self: organizer === state.currentUser },
        attendees: normalizeAttendees(resource.attendees),
        hangoutLink: state.calendarHangoutLinkOnly === false ? undefined : (meetUrl || undefined),
        conferenceData: meetUrl ? { conferenceId: conferenceData.conferenceId, entryPoints: [{ entryPointType: 'video', uri: meetUrl }] } : undefined
      });
      if (state.calendarHangoutLinkOnly === false) delete event.hangoutLink;
      state.calendarEvents[id] = event;
      return cloneJson(event);
    },
    get(calendarId, eventId) {
      record('Calendar.Events.get', [calendarId, eventId]);
      return cloneJson(accessibleEvent('get', calendarId, eventId));
    },
    patch(resource, calendarId, eventId, optionalArgs) {
      record('Calendar.Events.patch', [cloneJson(resource), calendarId, eventId, cloneJson(optionalArgs)]);
      const event = accessibleEvent('patch', calendarId, eventId);
      Object.keys(resource).forEach((key) => {
        event[key] = key === 'attendees' ? normalizeAttendees(resource.attendees) : cloneJson(resource[key]);
      });
      return cloneJson(event);
    },
    remove(calendarId, eventId, optionalArgs) {
      record('Calendar.Events.remove', [calendarId, eventId, cloneJson(optionalArgs)]);
      accessibleEvent('delete', calendarId, eventId);
      delete state.calendarEvents[eventId];
    }
  }
};

/**
 * An event is found only in its own calendar, and only when the running account owns that
 * calendar or it was shared with them (state.calendarShares[calendarId] = [emails]).
 */
function accessibleEvent(method, calendarId, eventId) {
  const calendar = resolveCalendarId(calendarId);
  const event = state.calendarEvents[eventId];
  const shared = (state.calendarShares || {})[calendar] || [];
  const allowed = calendar === state.currentUser || shared.indexOf(state.currentUser) !== -1;
  if (!event || event.calendarId !== calendar || !allowed) {
    throw new Error('API call to calendar.events.' + method + ' failed with error: Not Found');
  }
  return event;
}

const CalendarApp = {
  getCalendarById(id) {
    record('CalendarApp.getCalendarById', [id]);
    return state.calendarExists ? { getName: () => 'Reservation Calendar' } : null;
  }
};

/* --------------------------- UrlFetch / Script / Drive --------------------------- */

function httpResponse(code, body) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return {
    getResponseCode: () => code,
    getContentText: () => text
  };
}

function fetchResponse(url, params) {
  if (!state.urlFetchHandler) return httpResponse(404, { error: 'no handler for ' + url });
  const result = state.urlFetchHandler(url, params || {});
  if (result && typeof result.getResponseCode === 'function') return result;
  return httpResponse(result && result.code !== undefined ? result.code : 200, result ? result.body : undefined);
}

const UrlFetchApp = {
  fetch(url, params) {
    record('UrlFetchApp.fetch', [url, cloneJson(params)]);
    return fetchResponse(url, params);
  },
  /** Every request is recorded like a single fetch so tests can inspect them the same way. */
  fetchAll(requests) {
    record('UrlFetchApp.fetchAll', [requests.length]);
    return requests.map((request) => {
      const params = Object.assign({}, request);
      delete params.url;
      record('UrlFetchApp.fetch', [request.url, cloneJson(params)]);
      return fetchResponse(request.url, params);
    });
  }
};

function triggerHandle(trigger) {
  return { getHandlerFunction: () => trigger.handler, getUniqueId: () => trigger.id };
}

/** Like the real ScriptApp, an account only sees and deletes the triggers it installed itself. */
const ScriptApp = {
  getOAuthToken() { return state.oauthToken; },
  getProjectTriggers() {
    return state.triggers.filter((trigger) => trigger.owner === state.currentUser).map(triggerHandle);
  },
  deleteTrigger(handle) {
    record('ScriptApp.deleteTrigger', [handle.getHandlerFunction()]);
    const index = state.triggers.findIndex((trigger) => trigger.id === handle.getUniqueId() && trigger.owner === state.currentUser);
    if (index === -1) throw new Error('Trigger not found');
    state.triggers.splice(index, 1);
  },
  newTrigger(handler) {
    const trigger = { handler: handler, owner: state.currentUser };
    const builder = {
      timeBased() { return builder; },
      everyMinutes(minutes) { trigger.everyMinutes = minutes; return builder; },
      create() {
        record('ScriptApp.newTrigger', [handler, trigger.everyMinutes]);
        state.triggerSeq = (state.triggerSeq || 0) + 1;
        trigger.id = 'trigger-' + state.triggerSeq;
        state.triggers.push(trigger);
        return triggerHandle(trigger);
      }
    };
    return builder;
  }
};

function driveUser(email) {
  return { getEmail: () => email };
}

function driveFolder(id, name) {
  const data = state.driveFolders[id];
  return {
    getId: () => id,
    getName: () => name,
    getUrl: () => 'https://drive.google.com/drive/folders/' + id,
    getOwner: () => driveUser(data.owner || state.currentUser),
    getFoldersByName(childName) {
      record('DriveFolder.getFoldersByName', [id, childName]);
      const matches = Object.keys(state.driveFolders).filter((childId) => state.driveFolders[childId].parent === id && state.driveFolders[childId].name === childName);
      let index = 0;
      return { hasNext: () => index < matches.length, next: () => driveFolder(matches[index++], childName) };
    },
    getFiles() {
      const ids = Object.keys(state.driveFiles).filter((fileId) => state.driveFiles[fileId].folderId === id);
      let index = 0;
      return { hasNext: () => index < ids.length, next: () => driveFile(ids[index++]) };
    },
    addViewer(email) {
      record('DriveFolder.addViewer', [id, email]);
      if (state.failShareFor && state.failShareFor.indexOf(email) !== -1) throw new Error('Sharing outside the domain is not allowed');
      data.viewers = (data.viewers || []).concat([email]);
      return this;
    },
    getViewers: () => (data.viewers || []).map(driveUser),
    createFolder(childName) {
      record('DriveFolder.createFolder', [id, childName]);
      state.driveSeq += 1;
      const childId = 'folder-' + state.driveSeq;
      state.driveFolders[childId] = { name: childName, owner: state.currentUser, parent: id, sharedWith: [] };
      return driveFolder(childId, childName);
    }
  };
}

function driveFile(id) {
  const data = state.driveFiles[id];
  const list = (key) => data[key].map(driveUser);
  const remove = (key, email) => {
    const index = data[key].indexOf(email);
    if (index === -1) throw new Error('Invalid argument: ' + email);
    data[key].splice(index, 1);
  };
  return {
    getId: () => id,
    getName: () => data.name,
    getUrl: () => 'https://drive.google.com/file/d/' + id + '/view',
    setName(name) { data.name = name; return this; },
    getParents() {
      const parents = data.folderId ? [driveFolder(data.folderId, state.driveFolders[data.folderId].name)] : [];
      let index = 0;
      return { hasNext: () => index < parents.length, next: () => parents[index++] };
    },
    moveTo(folder) {
      record('DriveFile.moveTo', [id, folder.getId()]);
      data.folderId = folder.getId();
      return this;
    },
    setSharing(access, permission) {
      record('DriveFile.setSharing', [id, access, permission]);
      data.sharing = access + '/' + permission;
      return this;
    },
    getEditors: () => list('editors'),
    getViewers: () => list('viewers'),
    removeEditor(email) { record('DriveFile.removeEditor', [id, email]); remove('editors', email); return this; },
    removeViewer(email) { record('DriveFile.removeViewer', [id, email]); remove('viewers', email); return this; }
  };
}

/** A folder opens for its owner, the accounts it was shared with, and anyone who can open its parent. */
function canOpenFolder(folder) {
  if (!folder.owner || folder.owner === state.currentUser || (folder.sharedWith || []).indexOf(state.currentUser) !== -1) return true;
  return !!folder.parent && !!state.driveFolders[folder.parent] && canOpenFolder(state.driveFolders[folder.parent]);
}

const DriveApp = {
  Access: { PRIVATE: 'PRIVATE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK' },
  Permission: { NONE: 'NONE', VIEW: 'VIEW', EDIT: 'EDIT' },
  getFolderById(id) {
    record('DriveApp.getFolderById', [id]);
    const folder = state.driveFolders[id];
    if (!folder || !canOpenFolder(folder)) throw new Error('No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.');
    return driveFolder(id, folder.name);
  },
  createFolder(name) {
    record('DriveApp.createFolder', [name]);
    state.driveSeq += 1;
    const id = 'folder-' + state.driveSeq;
    state.driveFolders[id] = { name: name, owner: state.currentUser };
    return driveFolder(id, name);
  },
  /** Supports the query the code uses: title = "<name>" and trashed = false. */
  searchFolders(query) {
    record('DriveApp.searchFolders', [query]);
    const title = (/title = "([^"]*)"/.exec(query) || [])[1];
    const matches = Object.keys(state.driveFolders).filter((id) => state.driveFolders[id].name === title && canOpenFolder(state.driveFolders[id]));
    let index = 0;
    return { hasNext: () => index < matches.length, next: () => { const id = matches[index++]; return driveFolder(id, state.driveFolders[id].name); } };
  },
  getFileById(id) {
    record('DriveApp.getFileById', [id]);
    if (!state.driveFiles[id]) throw new Error('No item with the given ID could be found.');
    return driveFile(id);
  }
};

/** เพิ่มไฟล์ใน Drive จำลอง (ใช้กับไฟล์บันทึก Meet) — options.editors/viewers = อีเมลที่ Meet แชร์ให้ */
function addDriveFile(id, name, options) {
  const opts = options || {};
  state.driveFiles[id] = { name: name, folderId: opts.folderId || '', editors: (opts.editors || []).slice(), viewers: (opts.viewers || []).slice(), sharing: opts.sharing || 'DOMAIN_WITH_LINK/VIEW' };
}

/** โฟลเดอร์ใน Drive จำลองของเจ้าของที่ระบุ แชร์ให้บัญชีอื่นได้ */
function addDriveFolder(id, name, owner, sharedWith) {
  state.driveFolders[id] = { name: name, owner: owner, sharedWith: (sharedWith || []).slice() };
}

const MailApp = {
  sendEmail(message) {
    record('MailApp.sendEmail', [cloneJson(message)]);
    state.mails.push(cloneJson(message));
  }
};

/* ------------------------------ Html / Content ------------------------------ */

function htmlOutput(content) {
  const output = {
    title: '',
    xFrame: '',
    getContent: () => content,
    setTitle(title) { output.title = title; return output; },
    setXFrameOptionsMode(mode) { output.xFrame = mode; return output; },
    metaTags: {},
    addMetaTag(name, content) { output.metaTags[name] = content; return output; }
  };
  return output;
}

const HtmlService = {
  XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
  createTemplateFromFile(name) {
    record('HtmlService.createTemplateFromFile', [name]);
    const file = path.join(ROOT, name + '.html');
    const source = fs.readFileSync(file, 'utf8');
    return {
      evaluate() {
        const content = source.replace(/<\?!=\s*include\('([^']+)'\);\s*\?>/g, (_, include) => fs.readFileSync(path.join(ROOT, include + '.html'), 'utf8'));
        return htmlOutput(content);
      }
    };
  },
  createHtmlOutputFromFile(name) {
    return htmlOutput(fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8'));
  },
  createHtmlOutput(content) {
    return htmlOutput(String(content));
  }
};

const ContentService = {
  MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
  createTextOutput(text) {
    const output = {
      text: text,
      mimeType: 'TEXT',
      getContent: () => text,
      getMimeType: () => output.mimeType,
      setMimeType(mimeType) { output.mimeType = mimeType; return output; }
    };
    return output;
  }
};

function install(target) {
  Object.assign(target, {
    SpreadsheetApp, PropertiesService, CacheService, LockService, Utilities,
    Calendar, CalendarApp, UrlFetchApp, ScriptApp, DriveApp, MailApp, HtmlService, ContentService
  });
}

module.exports = {
  install,
  reset,
  get state() { return state; },
  failNext,
  callsOf,
  httpResponse,
  addDriveFile,
  addDriveFolder,
  coerceCell,
  FakeSheet,
  FakeSpreadsheet,
  OUT_OF_BOUNDS
};
