'use strict';

// Fixes of 30 Nov 2026 (review of V2.5.1): changes made at the same time no longer undo each
// other, a booking that is saved is never reported as failed (no second meeting), a booking that
// is not saved leaves no Calendar invitation behind, and a few slow paths read less.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';

function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60000).toISOString();
}

function signIn() {
  globalThis.MemberService.setMasterKey(MASTER);
  const res = globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER });
  assert.equal(res.ok, true, res.error && res.error.message);
  return res.data.token;
}

function onlineInput(overrides) {
  return g.bookingInput(Object.assign({
    priority: 'NORMAL',
    meetingType: 'ONLINE',
    roomId: 'ONLINE',
    attendeeEmails: ['cohost@gmail.com']
  }, overrides || {}));
}

function book(token, input) {
  return globalThis.routeApi('createBooking', Object.assign(input, { memberToken: token }));
}

test('a cancel made while the auto-end check is running is not undone by it', () => {
  g.fresh();
  let cancelledMidway = false;
  g.meetApiOk({
    handler: (url) => {
      if (/conferenceRecords\?filter=/.test(url)) return { code: 200, body: { conferenceRecords: [{ name: 'conferenceRecords/c1', space: 'spaces/sp1' }] } };
      if (/conferenceRecords\/c1\/participants/.test(url)) {
        // Another request cancels the booking while this check is between its read and its write.
        if (!cancelledMidway) {
          cancelledMidway = true;
          const id = g.rows('bookings')[0].id;
          globalThis.BookingService.cancelBooking(id, 'admin@example.com');
        }
        return { code: 200, body: { participants: [{ name: 'p1' }] } };
      }
      return null;
    }
  });
  const token = signIn();
  const res = book(token, onlineInput({ startTime: minutesFromNow(-5), endTime: minutesFromNow(55) }));
  assert.equal(res.ok, true, res.error && res.error.message);
  globalThis.MeetAutoEndService.monitorActiveConferences();
  assert.ok(cancelledMidway);
  const saved = g.rows('bookings')[0];
  assert.equal(saved.status, 'CANCELLED');
  assert.ok(saved.singletonSince, 'the auto-end field itself is still saved');
});

test('the recording sync writes only its own fields (an attendee change made meanwhile stays)', () => {
  g.fresh();
  g.meetApiOk();
  const token = signIn();
  const res = book(token, onlineInput({ startTime: minutesFromNow(-5), endTime: minutesFromNow(55) }));
  assert.equal(res.ok, true, res.error && res.error.message);
  const stale = globalThis.DatabaseService.findByKey('bookings', 'id', res.data.id);
  // someone changes the co-hosts after the sync read the booking
  globalThis.DatabaseService.upsertByKey('bookings', 'id', res.data.id, { id: res.data.id, attendeeEmails: 'new@gmail.com' });
  stale.recordingFileId = '';
  // the sync's write (same code path as syncBooking's final save)
  const source = require('node:fs').readFileSync(require('node:path').join(g.ROOT, 'MeetRecordingService.js'), 'utf8');
  assert.ok(!/upsertByKey\('bookings', 'id', booking\.id, booking\)/.test(source), 'no whole-booking write left in the recording sync');
  const autoEnd = require('node:fs').readFileSync(require('node:path').join(g.ROOT, 'MeetAutoEndService.js'), 'utf8');
  assert.ok(!/upsertByKey\('bookings', 'id', booking\.id, booking\)/.test(autoEnd), 'no whole-booking write left in auto-end');
  assert.equal(g.rows('bookings')[0].attendeeEmails, 'new@gmail.com');
});

test('the Calendar/Meet calls of an online booking run outside the booking lock', () => {
  g.fresh();
  g.meetApiOk();
  const token = signIn();
  g.mock.state.calls = [];
  const res = book(token, onlineInput());
  assert.equal(res.ok, true, res.error && res.error.message);
  const names = g.mock.state.calls.map((call) => call.name);
  const insertAt = names.indexOf('Calendar.Events.insert');
  const lockAt = names.indexOf('LockService.waitLock');
  assert.ok(insertAt !== -1 && lockAt !== -1);
  assert.ok(insertAt < lockAt, 'the event is created before the lock is taken');
});

test('an online booking that cannot be saved removes its Calendar event (no stray invitation)', () => {
  g.fresh();
  g.meetApiOk();
  const token = signIn();
  const original = globalThis.DatabaseService.appendObject;
  globalThis.DatabaseService.appendObject = (name, object) => {
    if (name === 'bookings') throw new Error('Service Spreadsheets failed');
    return original(name, object);
  };
  const res = book(token, onlineInput());
  globalThis.DatabaseService.appendObject = original;
  assert.equal(res.ok, false);
  assert.match(res.error.message, /Service Spreadsheets failed/);
  assert.deepEqual(Object.keys(g.mock.state.calendarEvents), []);
  assert.equal(g.audit('BOOKING_ORPHAN_EVENT_REMOVED').length, 1);
});

test('a saved booking is reported as saved even if the usage counter fails', () => {
  g.fresh();
  const token = signIn();
  globalThis.UsageAnalyticsService.track = () => { throw new Error('usage sheet full'); };
  const res = book(token, g.bookingInput({ priority: 'NORMAL' }));
  assert.equal(res.ok, true, res.error && res.error.message);
  assert.equal(g.rows('bookings').length, 1);
});

test('the same form sent twice (lost reply, pressed again) gives one booking and one meeting', () => {
  g.fresh();
  g.meetApiOk();
  const token = signIn();
  const first = book(token, onlineInput({ requestId: 'req-1234-abcd' }));
  const again = book(token, onlineInput({ requestId: 'req-1234-abcd' }));
  assert.equal(first.ok, true, first.error && first.error.message);
  assert.equal(again.ok, true, again.error && again.error.message);
  assert.equal(again.data.id, first.data.id);
  assert.equal(again.data.duplicateRequest, true);
  assert.equal(g.rows('bookings').length, 1);
  assert.equal(Object.keys(g.mock.state.calendarEvents).length, 1);
  // a new form (new id) is a new booking
  const other = book(token, onlineInput({ requestId: 'req-5678-efgh' }));
  assert.equal(other.ok, true);
  assert.equal(g.rows('bookings').length, 2);
});

test('an unknown meeting type is refused (it was shown unescaped in the admin page)', () => {
  g.fresh();
  const token = signIn();
  const res = book(token, g.bookingInput({ priority: 'NORMAL', meetingType: 'x" onmouseover="alert(1)' }));
  assert.equal(res.ok, false);
  assert.match(res.error.message, /รูปแบบการประชุมไม่ถูกต้อง/);
  assert.equal(g.rows('bookings').length, 0);
});

test('clearing all bookings needs the typed phrase, keeps a backup and leaves past meetings in Calendar', () => {
  g.fresh();
  g.meetApiOk();
  const token = signIn();
  const past = book(token, onlineInput({ startTime: minutesFromNow(-10), endTime: minutesFromNow(-1) }));
  const upcoming = book(token, onlineInput({ startTime: minutesFromNow(120), endTime: minutesFromNow(180) }));
  assert.equal(past.ok, true, past.error && past.error.message);
  assert.equal(upcoming.ok, true, upcoming.error && upcoming.error.message);
  const sessionToken = g.loginAdmin();

  const refused = globalThis.routeApi('adminClearBookingData', { sessionToken });
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /ล้างข้อมูลจอง/);
  assert.equal(g.rows('bookings').length, 2);

  const cleared = globalThis.routeApi('adminClearBookingData', { sessionToken, confirmText: 'ล้างข้อมูลจอง' });
  assert.equal(cleared.ok, true, cleared.error && cleared.error.message);
  assert.equal(g.rows('bookings').length, 0);
  assert.match(cleared.data.backupSheet, /^backup_bookings_/);
  const backup = g.mock.state.spreadsheets[g.SPREADSHEET_ID].getSheetByName(cleared.data.backupSheet);
  assert.equal(backup.objects().length, 2);
  assert.ok(g.mock.state.calendarEvents[past.data.calendarEventId], 'the past meeting stays');
  assert.ok(!g.mock.state.calendarEvents[upcoming.data.calendarEventId], 'the upcoming meeting is cancelled');
});

test('a remembered sign-in is checked from the cache, and sign-out / disabling ends it at once', () => {
  g.fresh();
  const token = signIn();
  assert.equal(globalThis.routeApi('memberVerify', { memberToken: token }).ok, true);
  g.loadGasFiles(); // a new request
  let sessionReads = 0;
  const original = globalThis.DatabaseService.listObjects;
  globalThis.DatabaseService.listObjects = (name) => {
    if (name === 'member_sessions') sessionReads += 1;
    return original(name);
  };
  assert.equal(globalThis.routeApi('memberVerify', { memberToken: token }).ok, true);
  assert.equal(sessionReads, 0, 'the sessions sheet is not scanned again');
  globalThis.DatabaseService.listObjects = original;

  globalThis.routeApi('memberLogout', { memberToken: token });
  assert.equal(globalThis.routeApi('memberVerify', { memberToken: token }).ok, false);

  const second = signIn();
  const sessionToken = g.loginAdmin();
  const member = g.rows('members').find((row) => row.email === 'tsmile.hr@gmail.com');
  const saved = globalThis.routeApi('adminSaveAccount', { sessionToken, account: { id: member.id, email: member.email, fullName: member.fullName, role: 'USER', active: false } });
  assert.equal(saved.ok, true, saved.error && saved.error.message);
  assert.equal(globalThis.routeApi('memberVerify', { memberToken: second }).ok, false);
});

test('the audit page reads only the newest rows; expired sign-ins are not logged as errors', () => {
  g.fresh();
  for (let i = 0; i < 400; i += 1) globalThis.AuditLogService.log('t', 'FILLER', 'x', String(i), {});
  globalThis.AuditLogService.log('t', 'NEWEST', 'x', 'last', {});
  const sessionToken = g.loginAdmin();
  const res = globalThis.routeApi('adminAuditLogs', { sessionToken, limit: 100 });
  assert.equal(res.ok, true);
  assert.equal(res.data.length, 100);
  assert.ok(res.data.some((row) => row.action === 'NEWEST'));

  const before = g.audit('API_ERROR').length;
  assert.equal(globalThis.routeApi('memberVerify', { memberToken: 'old-token' }).ok, false);
  assert.equal(globalThis.routeApi('adminVerifySession', { sessionToken: 'old-token' }).ok, false);
  assert.equal(g.audit('API_ERROR').length, before);
  // other errors are still logged
  globalThis.routeApi('nope', {});
  assert.equal(g.audit('API_ERROR').length, before + 1);
});

test('a very long audit entry is shortened instead of being lost', () => {
  g.fresh();
  globalThis.AuditLogService.log('t', 'HUGE', 'x', '1', { text: 'ก'.repeat(60000) });
  const row = g.audit('HUGE')[0];
  assert.ok(row, 'the entry is saved');
  assert.ok(String(row.details).length < 50000);
});

test('contacts used again are counted with one read of the email column', () => {
  g.fresh();
  globalThis.ContactService.recordUsage(['a@gmail.com', 'b@gmail.com'], { 'a@gmail.com': 'เอ' }, 'x');
  globalThis.ContactService.recordUsage(['a@gmail.com', 'b@gmail.com', 'c@gmail.com'], { 'b@gmail.com': 'บี' }, 'x');
  const byEmail = {};
  g.rows('contacts').forEach((row) => { byEmail[row.email] = row; });
  assert.equal(Number(byEmail['a@gmail.com'].useCount), 2);
  assert.equal(byEmail['a@gmail.com'].name, 'เอ');
  assert.equal(Number(byEmail['b@gmail.com'].useCount), 2);
  assert.equal(byEmail['b@gmail.com'].name, 'บี');
  assert.equal(Number(byEmail['c@gmail.com'].useCount), 1);
  assert.equal(g.rows('contacts').length, 3);
});
