'use strict';

// The booking form offers "ไม่ต้องสรุปประชุมนี้ด้วย AI" for online meetings and sends it with the booking.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g } = require('../helpers/ui');

test('the opt-out tick shows for online meetings only and is saved with the booking', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await app.choose('input[name="meetingType"][value="ONSITE"]');
  assert.ok(!app.visible('#summaryOptOutToggle'), 'hidden for onsite meetings');
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', title: 'สัมภาษณ์งาน', daysAhead: 4, requesterEmail: 'tsmile.hr@gmail.com' });
  assert.ok(app.visible('#summaryOptOutToggle'));
  await app.type('#attendeeInput', 'boss@gmail.com');
  await app.click('#attendeeAddButton');
  await app.choose('#summaryOptOutToggle');
  await app.submitBooking();
  assert.doesNotMatch(app.result().title, /ไม่สำเร็จ/, app.result().message);
  const call = app.calls.find((item) => item.action === 'createBooking');
  assert.equal(call.data.summaryOptOut, 'true');
  assert.equal(String(globalThis.DatabaseService.listObjects('bookings')[0].summaryOptOut), 'true');
  await app.closeResult();
  assert.equal(app.$('#summaryOptOutToggle').checked, false, 'cleared for the next booking');
  await app.click('.tab-button[data-tab="mine"]');
  assert.match(app.text('#myUpcomingList'), /ไม่สรุปด้วย AI/);
  app.close();
});
