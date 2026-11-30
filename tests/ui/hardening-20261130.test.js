'use strict';

// Page-side fixes of 30 Nov 2026: booking data is always escaped in the admin views, a saved
// booking is never shown as failed, the same form never makes two meetings, a saved sign-in
// survives a network hiccup, co-hosts are never silently dropped, and clearing all bookings
// needs the typed phrase.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g } = require('../helpers/ui');

const noPageErrors = (app) => assert.ok(app.logs.every(([level]) => level !== 'jsdomError'), JSON.stringify(app.logs));

test('a meeting type with markup in the sheet is shown as text in every admin view', async () => {
  const app = await openApp();
  const evil = 'x" onmouseover="window.__pwned=1';
  globalThis.DatabaseService.appendObject('bookings', {
    id: 'evil-1', status: 'CONFIRMED', roomId: 'ROOM-101', roomName: 'Meeting Room 101', title: 'ทดสอบ',
    requesterName: 'x', startTime: g.future(2, 10), endTime: g.future(2, 11), meetingType: evil, department: 'บริหารสำนักงาน'
  });
  await app.loginAdmin();
  const html = app.document.body.innerHTML;
  assert.ok(!app.document.querySelector('[onmouseover]'), 'no attribute was injected');
  assert.ok(!/class="badge x" onmouseover/.test(html));
  noPageErrors(app);
  app.close();
});

test('the booking is shown as saved even if the admin list refresh fails afterwards', async () => {
  const app = await openApp();
  await app.loginAdmin();
  app.override('listBookings', { fail: 'network error' });
  app.override('adminBookings', { fail: 'network error' });
  await app.click('.tab-button[data-tab="booking"]');
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-101', title: 'ประชุมหลังรีเฟรชพัง', daysAhead: 3 });
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  assert.equal(globalThis.DatabaseService.listObjects('bookings').length, 1);
  app.close();
});

test('pressing "จอง" again after a lost reply returns the same booking (one meeting only)', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมออนไลน์', daysAhead: 5, requesterEmail: 'tsmile.hr@gmail.com' });
  await app.type('#attendeeInput', 'somchai@gmail.com');
  await app.click('#attendeeAddButton');
  // the server saves the booking but the reply never reaches the page
  app.override('createBooking', { fail: 'NetworkError: connection lost' });
  await app.submitBooking();
  assert.match(app.result().title, /ไม่สำเร็จ/);
  const firstId = app.calls.filter((call) => call.action === 'createBooking')[0].data.requestId;
  assert.ok(firstId, 'the form carries a request id');
  // what the server did with that first request
  globalThis.api('createBooking', app.calls.filter((call) => call.action === 'createBooking')[0].data);
  await app.closeResult();
  app.clearOverride('createBooking');
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  const sent = app.calls.filter((call) => call.action === 'createBooking');
  assert.equal(sent[1].data.requestId, firstId, 'the retry sends the same id');
  assert.equal(globalThis.DatabaseService.listObjects('bookings').length, 1);
  assert.equal(Object.keys(g.mock.state.calendarEvents).length, 1);
  // the next new form gets a new id
  await app.closeResult();
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-102', title: 'อีกห้อง', daysAhead: 6 });
  await app.submitBooking();
  const third = app.calls.filter((call) => call.action === 'createBooking')[2];
  assert.notEqual(third.data.requestId, firstId);
  app.close();
});

test('a saved sign-in is kept when the check fails for a network reason, and dropped when it is rejected', async () => {
  const first = await openApp();
  await first.loginMember();
  const saved = first.window.localStorage.getItem('member_session');
  assert.ok(saved);
  first.close();

  const flaky = await openApp({ fresh: false, storage: { member_session: saved }, overrides: { memberVerify: { fail: 'NetworkError: timeout' } } });
  assert.ok(flaky.window.localStorage.getItem('member_session'), 'kept after a network error');
  flaky.close();

  const rejected = await openApp({ fresh: false, storage: { member_session: saved }, overrides: { memberVerify: { response: { ok: false, error: { message: 'กรุณาเข้าสู่ระบบด้วยอีเมลและรหัสผ่านอีกครั้ง' } } } } });
  assert.equal(rejected.window.localStorage.getItem('member_session'), null, 'dropped when the server rejects it');
  rejected.close();
});

test('editing co-hosts after the limit was lowered keeps everyone and warns instead of dropping', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมใหญ่', daysAhead: 5, requesterEmail: 'tsmile.hr@gmail.com' });
  for (const email of ['a1@gmail.com', 'a2@gmail.com', 'a3@gmail.com']) {
    await app.type('#attendeeInput', email);
    await app.click('#attendeeAddButton');
  }
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  await app.closeResult();
  // the admin lowers the co-host limit; the page learns it on its next load
  globalThis.SettingsService.set('max_meeting_attendees', '2');
  const saved = app.window.localStorage.getItem('member_session');
  app.close();
  const again = await openApp({ fresh: false, storage: { member_session: saved } });
  await again.click('.tab-button[data-tab="mine"]');
  await again.click(again.$('#myUpcomingList .my-edit-attendees'));
  assert.ok(!again.$('#attendeeModal').hidden);
  const listed = again.text('#attendeeModalList');
  ['a1@gmail.com', 'a2@gmail.com', 'a3@gmail.com'].forEach((email) => assert.match(listed, new RegExp(email.replace('.', '\.'))));
  assert.match(again.text('#attendeeModalError'), /เกินขีดจำกัดปัจจุบัน/);
  again.close();
});

test('clearing all bookings asks for the typed phrase; a wrong phrase does nothing', async () => {
  const app = await openApp();
  globalThis.DatabaseService.appendObject('bookings', {
    id: 'b-1', status: 'CONFIRMED', roomId: 'ROOM-101', roomName: 'Meeting Room 101', title: 'คงไว้',
    requesterName: 'x', startTime: g.future(2, 10), endTime: g.future(2, 11), meetingType: 'ONSITE', department: 'บริหารสำนักงาน'
  });
  await app.loginAdmin();
  app.window.prompt = () => 'ok';
  await app.click('#adminClearBookingDataButton');
  assert.ok(!app.actions().includes('adminClearBookingData'));
  assert.equal(globalThis.DatabaseService.listObjects('bookings').length, 1);
  await app.closeResult();
  app.window.prompt = () => 'ล้างข้อมูลจอง';
  await app.click('#adminClearBookingDataButton');
  const call = app.calls.find((item) => item.action === 'adminClearBookingData');
  assert.equal(call.data.confirmText, 'ล้างข้อมูลจอง');
  assert.equal(globalThis.DatabaseService.listObjects('bookings').length, 0);
  app.close();
});
