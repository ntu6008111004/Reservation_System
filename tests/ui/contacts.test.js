'use strict';

// The page: people invited before appear as suggestions and quick picks, a new email gets an
// optional name box, and an online booking needs the booker email.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g } = require('../helpers/ui');

async function bookOnline(app, emails, names) {
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', daysAhead: 2 });
  for (const email of emails) {
    await app.type('#attendeeInput', email);
    await app.click('#attendeeAddButton');
  }
  Object.entries(names || {}).forEach(([email, name]) => {
    const input = app.$(`.attendee-name[data-email="${email}"]`);
    input.value = name;
    input.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  });
  await app.submitBooking();
}

test('a new email gets an optional name box; the name is saved with the booking', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await bookOnline(app, ['somchai@gmail.com', 'malee@gmail.com'], { 'somchai@gmail.com': 'สมชาย ใจดี' });
  const call = app.calls.find((item) => item.action === 'createBooking');
  assert.deepEqual(call.data.attendeeNames, { 'somchai@gmail.com': 'สมชาย ใจดี' });
  assert.equal(g.rows('contacts').find((row) => row.email === 'somchai@gmail.com').name, 'สมชาย ใจดี');
  app.close();
});

test('people invited before show as quick picks and suggestions with their names', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await bookOnline(app, ['somchai@gmail.com'], { 'somchai@gmail.com': 'สมชาย ใจดี' });
  await app.closeResult();
  // next booking: the list was refreshed after booking
  await app.choose('input[name="meetingType"][value="ONLINE"]');
  assert.ok(app.visible('#attendeeRecent'));
  const pick = app.$$('#attendeeRecent .contact-pick').find((button) => button.dataset.email === 'somchai@gmail.com');
  assert.ok(pick, 'quick pick for somchai');
  assert.match(pick.textContent, /สมชาย ใจดี/);
  const option = app.$$('#contactOptions option').find((item) => item.value === 'somchai@gmail.com');
  assert.equal(option.textContent, 'สมชาย ใจดี');
  // booking accounts are offered by name too
  assert.ok(app.$$('#contactOptions option').some((item) => item.value === 'acc.vamdt@gmail.com' && /ณัฐนันท์/.test(item.textContent)));
  await app.click(pick);
  assert.match(app.text('#attendeeList'), /สมชาย ใจดี/);
  assert.match(app.text('#attendeeList'), /somchai@gmail\.com/);
  assert.equal(app.$$('#attendeeList .attendee-name').length, 0, 'a known contact needs no name box');
  assert.ok(!app.$$('#attendeeRecent .contact-pick').some((button) => button.dataset.email === 'somchai@gmail.com'), 'a picked person leaves the quick picks');
  app.close();
});

test('an online booking without a booker email is stopped on the page (admin booking for someone)', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginAdmin();
  await app.click('.tab-button[data-tab="booking"]');
  await app.choose('input[name="meetingType"][value="ONLINE"]');
  assert.ok(app.visible('#requesterEmailNote'));
  assert.equal(app.$('#requesterEmail').required, true);
  await app.fillBooking({ meetingType: 'ONLINE', roomId: 'ONLINE', requesterEmail: '' });
  await app.type('#attendeeInput', 'a@gmail.com');
  await app.click('#attendeeAddButton');
  await app.submitBooking();
  assert.match(app.result().message, /ต้องใส่อีเมลผู้สร้างประชุม/);
  assert.ok(!app.actions().includes('createBooking'));
  await app.closeResult();
  await app.choose('input[name="meetingType"][value="ONSITE"]');
  assert.ok(!app.visible('#requesterEmailNote'));
  assert.equal(app.$('#requesterEmail').required, false);
  app.close();
});

test('"my bookings" links to the meeting folder once the recordings are filed', async () => {
  const app = await openApp();
  g.meetApiOk();
  await app.loginMember();
  await bookOnline(app, ['a@gmail.com']);
  await app.closeResult();
  const booking = globalThis.DatabaseService.listObjects('bookings')[0];
  globalThis.SettingsService.set('meet_recordings_admin_only', 'false');
  globalThis.DatabaseService.upsertByKey('bookings', 'id', booking.id, { id: booking.id, recordingFolderId: 'FOLDER123', recordingFileId: 'FILE1' });
  await app.click('.tab-button[data-tab="mine"]');
  const link = app.$$('#myUpcomingList a').find((a) => /โฟลเดอร์ประชุม/.test(a.textContent));
  assert.ok(link);
  assert.equal(link.getAttribute('href'), 'https://drive.google.com/drive/folders/FOLDER123');
  assert.ok(app.logs.every(([level]) => level !== 'jsdomError'), JSON.stringify(app.logs));
  app.close();
});

test('admins see the saved contacts, rename and remove them', async () => {
  const app = await openApp({ confirm: true });
  g.meetApiOk();
  await app.loginMember();
  await bookOnline(app, ['somchai@gmail.com', 'old@gmail.com']);
  await app.closeResult();
  await app.loginAdmin();
  assert.ok(app.$('.admin-subnav a[href="#adminContactsPanel"]'));
  await app.click('#adminContactsButton');
  assert.match(app.text('#adminContactsTableBody'), /somchai@gmail\.com/);
  app.window.prompt = () => 'สมชาย แก้ชื่อ';
  await app.click(app.$('[data-contact-action="rename"][data-email="somchai@gmail.com"]'));
  assert.match(app.text('#adminContactsTableBody'), /สมชาย แก้ชื่อ/);
  await app.click(app.$('[data-contact-action="remove"][data-email="old@gmail.com"]'));
  assert.ok(!/old@gmail\.com/.test(app.text('#adminContactsTableBody')));
  assert.equal(g.rows('contacts').length, 1);
  assert.ok(app.logs.every(([level]) => level !== 'jsdomError'), JSON.stringify(app.logs));
  app.close();
});
