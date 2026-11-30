'use strict';

// Speed changes must not change behaviour: headers are checked once per request and formatted only
// when written, rows are updated in one call, read-mostly sheets are read once per request but
// never served stale after a write, and the page gets its starting data with the HTML.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

// A new web request: Apps Script starts with fresh globals but the same spreadsheet.
function newRequest() {
  g.loadGasFiles();
}

function spyAll(method) {
  const ss = g.mock.state.spreadsheets[g.SPREADSHEET_ID];
  const counts = {};
  ss.getSheets().forEach((sheet) => {
    const original = sheet[method].bind(sheet);
    sheet[method] = (...args) => {
      counts[sheet.getName()] = (counts[sheet.getName()] || 0) + 1;
      return original(...args);
    };
  });
  return counts;
}

test('a sheet with correct headers is not reformatted or auto-resized on every read/write', () => {
  g.fresh();
  newRequest();
  const resized = spyAll('autoResizeColumns');
  const frozen = spyAll('setFrozenRows');
  globalThis.DatabaseService.listObjects('rooms');
  globalThis.DatabaseService.listObjects('bookings');
  globalThis.DatabaseService.appendObject('audit_logs', { id: 'x1', action: 'TEST' });
  globalThis.SettingsService.get('max_meeting_attendees', '');
  assert.deepEqual(resized, {});
  assert.deepEqual(frozen, {});
});

test('a sheet whose header row is wrong is still repaired, formatted and logged once the 6-hour check memory is gone', () => {
  g.fresh();
  const sheet = g.sheet('rooms');
  sheet.getRange(1, 2).setValue('broken');
  // the check memory expires (or was never there)
  Object.keys(g.mock.state.cache).filter((key) => key.indexOf('schema-ok:') === 0).forEach((key) => delete g.mock.state.cache[key]);
  newRequest();
  const resized = spyAll('autoResizeColumns');
  globalThis.DatabaseService.listObjects('rooms');
  assert.equal(sheet.getRange(1, 2).getValue(), 'name');
  assert.equal(resized.rooms, 1);
  assert.ok(g.audit('SCHEMA_REPAIR').some((row) => row.entityId === 'rooms'));
});

test('while the header check is remembered, requests skip it; repair still checks for real', () => {
  g.fresh();
  const sheet = g.sheet('rooms');
  newRequest();
  let headerReads = 0;
  const original = sheet.getLastColumn.bind(sheet);
  sheet.getLastColumn = () => { headerReads += 1; return original(); };
  globalThis.DatabaseService.listObjects('rooms');
  assert.equal(headerReads, 0, 'no header check while remembered');
  sheet.getLastColumn = original;
  // someone breaks the header by hand → the repair function fixes it even though it is remembered
  sheet.getRange(1, 2).setValue('broken');
  globalThis.repairDatabaseSchema();
  assert.equal(sheet.getRange(1, 2).getValue(), 'name');
});

test('the starting data is reused for 10 minutes and dropped at once by room/setting/department changes', () => {
  g.fresh();
  const first = globalThis.routeApi('bootstrap', {}).data;
  newRequest();
  const sheet = g.sheet('rooms');
  let roomReads = 0;
  const original = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => { roomReads += 1; return original(...args); };
  assert.deepEqual(globalThis.routeApi('bootstrap', {}).data, first);
  assert.equal(roomReads, 0, 'served from the cache');
  sheet.getRange = original;
  const put = g.mock.state.calls.filter((call) => call.name === 'CacheService.put' && call.args[0] === 'bootstrap:v1').pop();
  assert.equal(put.args[1], 600);

  const token = g.loginAdmin();
  // room switched off → gone from the starting data right away
  globalThis.routeApi('adminToggleRoom', { sessionToken: token, roomId: first.rooms[0].id, active: false });
  assert.ok(!globalThis.routeApi('bootstrap', {}).data.rooms.some((room) => room.id === first.rooms[0].id));
  // max co-hosts setting → seen right away
  globalThis.routeApi('adminUpdateFeatureSettings', { sessionToken: token, maxMeetingAttendees: 5 });
  assert.equal(Number(globalThis.routeApi('bootstrap', {}).data.settings.maxMeetingAttendees), 5);
  // a department added by an admin → seen right away
  globalThis.routeApi('adminAddDepartment', { sessionToken: token, name: 'ทดสอบความเร็ว' });
  assert.ok(globalThis.routeApi('bootstrap', {}).data.settings.departments.some((item) => item.name === 'ทดสอบความเร็ว'));
});

test('a broken cache never breaks the page', () => {
  g.fresh();
  const cache = globalThis.CacheService.getScriptCache();
  const original = { get: cache.get, put: cache.put };
  cache.get = () => { throw new Error('cache down'); };
  cache.put = () => { throw new Error('cache down'); };
  try {
    newRequest();
    const response = globalThis.routeApi('bootstrap', {});
    assert.equal(response.ok, true);
    assert.ok(response.data.rooms.length > 0);
  } finally {
    cache.get = original.get;
    cache.put = original.put;
  }
});

test('headers are checked once per request, not on every access', () => {
  g.fresh();
  newRequest();
  const ss = g.mock.state.spreadsheets[g.SPREADSHEET_ID];
  let lookups = 0;
  const original = ss.getSheetByName.bind(ss);
  ss.getSheetByName = (name) => { lookups += 1; return original(name); };
  for (let i = 0; i < 5; i++) globalThis.DatabaseService.listObjects('bookings');
  assert.equal(lookups, 1);
});

test('upsertByKey updates the matching row in place and keeps the fields not given', () => {
  g.fresh();
  const D = globalThis.DatabaseService;
  D.appendObject('members', { id: 'A', email: 'a@x.com', fullName: 'เอ', role: 'USER', active: 'true' });
  D.appendObject('members', { id: 'B', email: 'b@x.com', fullName: 'บี', role: 'USER', active: 'true', phone: '081-000-0000' });
  D.upsertByKey('members', 'id', 'B', { id: 'B', fullName: 'บี ใหม่' });
  const rows = g.rows('members');
  assert.equal(rows.length, 2);
  const b = rows.find((row) => row.id === 'B');
  assert.equal(b.fullName, 'บี ใหม่');
  assert.equal(b.email, 'b@x.com');
  assert.equal(b.phone, '081-000-0000');
  assert.equal(rows.find((row) => row.id === 'A').fullName, 'เอ');
  // formula-looking text is still stored as plain text
  D.upsertByKey('members', 'id', 'A', { id: 'A', nickName: '=1+1' });
  assert.equal(g.rows('members').find((row) => row.id === 'A').nickName, '=1+1');
  // an unknown key appends
  D.upsertByKey('members', 'id', 'C', { id: 'C', email: 'c@x.com' });
  assert.equal(g.rows('members').length, 3);
  assert.throws(() => D.upsertByKey('members', 'nope', 'C', {}), /Unknown key field/);
});

test('settings and rooms are read once per request but never stale after a write', () => {
  g.fresh();
  newRequest();
  const sheet = g.sheet('settings');
  let reads = 0;
  const originalGetRange = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => { reads += 1; return originalGetRange(...args); };
  const S = globalThis.SettingsService;
  S.get('max_meeting_attendees');
  S.get('meet_auto_end_minutes');
  S.getBoolean('meet_cohosts_enabled', true);
  const afterThreeGets = reads;
  S.get('extra_departments');
  assert.equal(reads, afterThreeGets, 'no new sheet read for the 4th get');
  S.set('max_meeting_attendees', '7');
  assert.equal(String(S.get('max_meeting_attendees')), '7');
  // callers changing returned objects cannot change the kept copy
  const rooms = globalThis.DatabaseService.listObjects('rooms');
  rooms[0].name = 'changed by caller';
  assert.notEqual(globalThis.DatabaseService.listObjects('rooms')[0].name, 'changed by caller');
  // a room toggled through the API is seen at once in the same request
  const token = g.loginAdmin();
  const roomId = rooms[0].id;
  globalThis.routeApi('adminToggleRoom', { sessionToken: token, roomId, active: false });
  const room = globalThis.DatabaseService.listObjects('rooms').find((item) => item.id === roomId);
  assert.equal(String(room.active), 'false');
  assert.ok(!globalThis.routeApi('bootstrap', {}).data.rooms.some((item) => item.id === roomId));
});

test('the page HTML carries the starting data, safely escaped for a script block', () => {
  g.fresh();
  const json = globalThis.initialBootstrapJson_();
  assert.ok(!json.includes('<'), 'no raw < inside the script block');
  const parsed = JSON.parse(json);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.data.rooms.length > 0);
  assert.ok(Array.isArray(parsed.data.settings.departments));
  // a room name with "</script>" cannot break out of the block
  globalThis.DatabaseService.appendObject('rooms', { id: 'R-X', name: '</script><b>x', type: 'ONSITE', active: 'true' });
  newRequest();
  const tricky = globalThis.initialBootstrapJson_();
  assert.ok(!tricky.includes('</script>'));
  assert.ok(JSON.parse(tricky).data.rooms.some((room) => room.name === '</script><b>x'));
});

test('if the starting data cannot be built the page still opens (it loads it itself)', () => {
  g.fresh();
  const original = globalThis.routeApi;
  globalThis.routeApi = () => { throw new Error('boom'); };
  try {
    assert.equal(globalThis.initialBootstrapJson_(), 'null');
  } finally {
    globalThis.routeApi = original;
  }
});
