'use strict';

// Owner's rule (25 Nov 2026): no booking in the past; a meeting that started up to 15 minutes ago
// may still be booked. Checked on the server for every way of booking.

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

function book(token, startMinutes, endMinutes, overrides) {
  return globalThis.routeApi('createBooking', Object.assign(g.bookingInput(Object.assign({
    priority: 'NORMAL',
    startTime: minutesFromNow(startMinutes),
    endTime: minutesFromNow(endMinutes)
  }, overrides || {})), { memberToken: token }));
}

test('a start time in the past is refused (yesterday, 20 minutes ago)', () => {
  g.fresh();
  const token = signIn();
  [[-24 * 60, -23 * 60], [-20, 40]].forEach(([start, end]) => {
    const res = book(token, start, end);
    assert.equal(res.ok, false);
    assert.match(res.error.message, /จองย้อนหลังไม่ได้/);
  });
  assert.equal(g.rows('bookings').length, 0);
});

test('a meeting that started up to 15 minutes ago, or starts later, can still be booked', () => {
  g.fresh();
  const token = signIn();
  const justStarted = book(token, -10, 50, { roomId: 'ROOM-101' });
  assert.equal(justStarted.ok, true, justStarted.error && justStarted.error.message);
  const later = book(token, 120, 180, { roomId: 'ROOM-102' });
  assert.equal(later.ok, true, later.error && later.error.message);
});

test('admin bookings and online meetings follow the same rule', () => {
  g.fresh();
  g.meetApiOk();
  const sessionToken = g.loginAdmin();
  const admin = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({ priority: 'NORMAL', startTime: minutesFromNow(-60), endTime: minutesFromNow(-30) }), { sessionToken }));
  assert.equal(admin.ok, false);
  assert.match(admin.error.message, /จองย้อนหลังไม่ได้/);
  const token = signIn();
  const online = book(token, -60, 30, { meetingType: 'ONLINE', roomId: 'ONLINE', attendeeEmails: ['a@gmail.com'] });
  assert.equal(online.ok, false);
  assert.match(online.error.message, /จองย้อนหลังไม่ได้/);
  assert.equal(g.rows('bookings').length, 0);
});
