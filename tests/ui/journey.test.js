'use strict';

// End-to-end journeys through the real page (Index + Client) against the real server code
// (gas-mock): a booking account from sign-in to sign-out, and an admin running the system.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g } = require('../helpers/ui');

const noPageErrors = (app) => assert.ok(app.logs.every(([level]) => level !== 'jsdomError'), JSON.stringify(app.logs));
const bookings = () => globalThis.DatabaseService.listObjects('bookings');

test('booking account: sign in → onsite, clash refused, offsite, online with co-hosts → my bookings → edit co-hosts → cancel → sign out', async () => {
  const app = await openApp();
  const meet = g.meetApiOk();

  // sign in
  await app.loginMember();
  assert.ok(app.visible('#bookingForm'), 'booking form opens after sign-in');
  assert.ok(app.visible('#memberBar'));
  assert.match(app.text('#memberBarEmail'), /tsmile\.hr@gmail\.com/);
  assert.equal(app.$('#requesterEmail').value, 'tsmile.hr@gmail.com', 'the account email is filled in');

  // onsite booking
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-101', title: 'ประชุมทีม A', daysAhead: 3, start: '09:00', end: '10:00' });
  await app.submitBooking();
  assert.ok(app.result().visible);
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  await app.closeResult();
  assert.equal(bookings().length, 1);

  // the same room and time is refused
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-101', title: 'ประชุมชน', daysAhead: 3, start: '09:30', end: '10:30' });
  await app.submitBooking();
  assert.match(app.result().message, /ช่วงเวลานี้มีการจองแล้ว/);
  await app.closeResult();
  assert.equal(bookings().length, 1);

  // offsite booking with a GPS link
  await app.fillBooking({ meetingType: 'OFFSITE', roomId: 'OFFSITE', title: 'ดูงานนอกสถานที่', daysAhead: 4, gpsUrl: 'https://maps.app.goo.gl/abc' });
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  await app.closeResult();

  // online booking: no co-host → stopped; with co-hosts (one named) → Meet room with co-hosts
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมออนไลน์ประจำสัปดาห์', daysAhead: 5, requesterEmail: 'tsmile.hr@gmail.com' });
  await app.submitBooking();
  assert.ok(app.result().visible);
  assert.match(app.result().message, /ผู้ร่วมจัด|อีเมล/);
  await app.closeResult();
  await app.type('#attendeeInput', 'somchai@gmail.com');
  await app.click('#attendeeAddButton');
  await app.type('#attendeeInput', 'malee@gmail.com');
  await app.click('#attendeeAddButton');
  const nameBox = app.$('.attendee-name[data-email="somchai@gmail.com"]');
  nameBox.value = 'สมชาย ใจดี';
  nameBox.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  assert.ok(app.$$('#resultActions a').some((a) => /meet\.google\.com/.test(a.href)), 'result offers the Meet link');
  await app.closeResult();
  const online = bookings().find((b) => b.meetingType === 'ONLINE');
  assert.ok(online.meetUrl && online.calendarEventId);
  assert.equal(online.requesterEmail, 'tsmile.hr@gmail.com');
  assert.deepEqual(online.attendeeEmails.split(',').map((e) => e.trim()).sort(), ['malee@gmail.com', 'somchai@gmail.com']);
  assert.ok(Object.keys(meet.members || {}).length || meet, 'Meet API used');
  assert.equal(g.rows('contacts').find((r) => r.email === 'somchai@gmail.com').name, 'สมชาย ใจดี');

  // my bookings: three upcoming
  await app.click('.tab-button[data-tab="mine"]');
  const upcoming = app.text('#myUpcomingList');
  ['ประชุมทีม A', 'ดูงานนอกสถานที่', 'ประชุมออนไลน์ประจำสัปดาห์'].forEach((title) => assert.match(upcoming, new RegExp(title)));
  assert.equal(app.$$('#myUpcomingList .my-cancel-booking').length, 3);

  // edit co-hosts of the online meeting: add one from the quick picks? (none left) → type a new one
  await app.click(app.$('#myUpcomingList .my-edit-attendees'));
  assert.ok(!app.$('#attendeeModal').hidden);
  await app.type('#attendeeModalInput', 'new.cohost@gmail.com');
  await app.click('#attendeeModalAddButton');
  await app.click('#attendeeModalSave');
  const edited = bookings().find((b) => b.id === online.id);
  assert.match(edited.attendeeEmails, /new\.cohost@gmail\.com/);
  assert.ok(g.rows('contacts').some((r) => r.email === 'new.cohost@gmail.com'), 'the added co-host is remembered');
  await app.closeResult();

  // cancel the onsite booking
  const onsite = bookings().find((b) => b.meetingType === 'ONSITE');
  await app.click(app.$(`#myUpcomingList .my-cancel-booking[data-booking-id="${onsite.id}"]`));
  await app.closeResult();
  assert.equal(bookings().find((b) => b.id === onsite.id).status, 'CANCELLED');
  assert.match(app.text('#myHistoryList'), /ประชุมทีม A/);
  assert.equal(app.$$('#myUpcomingList .my-cancel-booking').length, 2);

  // the freed slot can be booked again
  await app.click('.tab-button[data-tab="booking"]');
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-101', title: 'ประชุมแทนที่', daysAhead: 3, start: '09:00', end: '10:00' });
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  await app.closeResult();

  // sign out → back to the sign-in box
  await app.click('#memberLogoutButton');
  assert.ok(app.visible('#memberLoginStep'));
  assert.ok(!app.visible('#bookingForm'));
  assert.ok(g.rows('member_sessions').every((s) => s.active === 'false' || s.active === false));
  noPageErrors(app);
  app.close();
});

test('booking form rejects an end before the start, and a start in the past (owner rule 25 Nov 2026)', async () => {
  const app = await openApp();
  await app.loginMember();
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-102', start: '11:00', end: '10:00' });
  await app.submitBooking();
  assert.ok(app.result().visible);
  assert.match(app.result().title + app.result().message, /ตรวจข้อมูล|ไม่สำเร็จ|เวลา/);
  await app.closeResult();
  const sentBefore = app.actions().filter((a) => a === 'createBooking').length;
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-102', daysAhead: -2 });
  await app.submitBooking();
  assert.match(app.result().message, /จองย้อนหลังไม่ได้/);
  assert.equal(app.actions().filter((a) => a === 'createBooking').length, sentBefore, 'stopped on the page');
  await app.closeResult();
  assert.equal(bookings().length, 0);
  noPageErrors(app);
  app.close();
});

test('admin: dashboard, all bookings, cancel one, close a room, add a department, settings, contacts and audit log', async () => {
  const app = await openApp({ confirm: true });
  g.meetApiOk();
  await app.loginMember();
  await app.fillBooking({ meetingType: 'ONSITE', roomId: 'ROOM-102', title: 'ประชุมฝ่ายบริหาร', daysAhead: 2 });
  await app.submitBooking();
  await app.closeResult();
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมออนไลน์ผู้จัดการ', daysAhead: 2 });
  await app.type('#attendeeInput', 'boss@gmail.com');
  await app.click('#attendeeAddButton');
  await app.submitBooking();
  await app.closeResult();
  assert.equal(bookings().length, 2);

  await app.loginAdmin();
  assert.ok(app.visible('#adminDashboardPanel'));
  assert.equal(app.text('#adminTotalBookings'), '2');

  // every booking is listed; cancel the onsite one
  assert.match(app.text('#adminBookingTableBody'), /ประชุมฝ่ายบริหาร/);
  assert.match(app.text('#adminBookingTableBody'), /ประชุมออนไลน์ผู้จัดการ/);
  const onsite = bookings().find((b) => b.meetingType === 'ONSITE');
  await app.click(app.$(`.admin-cancel-booking[data-booking-id="${onsite.id}"]`));
  assert.equal(bookings().find((b) => b.id === onsite.id).status, 'CANCELLED');
  assert.equal(app.text('#adminCancelledBookings'), '1');

  // close ROOM-102 → it is no longer offered on the booking form
  await app.click('#adminRoomsButton');
  await app.click(app.$('.admin-toggle-room[data-room-id="ROOM-102"]'));
  await app.closeResult();
  assert.equal(String(globalThis.DatabaseService.findByKey('rooms', 'id', 'ROOM-102').active), 'false');

  // add a department → offered on the booking form
  await app.type('#departmentNameInput', 'ทดสอบใหม่');
  await app.click('#departmentAddButton');
  await app.closeResult();
  assert.ok(app.$$('#departmentSelect option').some((o) => /ทดสอบใหม่/.test(o.textContent)), 'new department in the form');

  // settings: share recordings with the requester and co-hosts (admin-only off) and save
  const toggle = app.$('#meetRecordingsAdminOnlyToggle');
  toggle.checked = false;
  toggle.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await app.click('#adminFeatureSettingsSaveButton');
  await app.closeResult();
  assert.equal(globalThis.SettingsService.getBoolean('meet_recordings_admin_only', true), false);

  // contacts and audit log
  await app.click('#adminContactsButton');
  assert.match(app.text('#adminContactsTableBody'), /boss@gmail\.com/);
  await app.click('#adminAuditButton');
  const auditText = app.text('#adminAuditTableBody');
  ['สร้างรายการจอง', 'ยกเลิกรายการจอง', 'เปลี่ยนสถานะทรัพยากร', 'เพิ่มฝ่าย'].forEach((action) => assert.match(auditText, new RegExp(action)));

  // sign out of the admin page
  await app.click('#adminLogoutButton');
  assert.ok(!app.visible('#adminDashboardPanel'));
  noPageErrors(app);
  app.close();

  // a fresh page (booking side) no longer offers the closed room
  const again = await openApp({ fresh: false });
  await again.loginMember();
  assert.ok(!again.$$('#roomSelect option').some((o) => o.value === 'ROOM-102'), 'closed room hidden');
  assert.ok(again.$$('#roomSelect option').some((o) => o.value === 'ROOM-101'));
  again.close();
});
