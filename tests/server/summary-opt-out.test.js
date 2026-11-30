'use strict';

// "ไม่ต้องสรุปประชุมนี้ด้วย AI" (owner's request, 30 Nov 2026): the booker can keep a meeting
// (e.g. a job interview) away from Gemini; it is still recorded and the video links are emailed.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';

function book(optOut) {
  globalThis.MemberService.setMasterKey(MASTER);
  const token = globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }).data.token;
  const res = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({
    priority: 'NORMAL', meetingType: 'ONLINE', roomId: 'ONLINE', title: 'สัมภาษณ์งาน', requesterEmail: 'tsmile.hr@gmail.com',
    attendeeEmails: ['boss@gmail.com'], summaryOptOut: optOut
  }), { memberToken: token }));
  assert.equal(res.ok, true, res.error && res.error.message);
  const end = Date.now() - 40 * 60000;
  globalThis.DatabaseService.upsertByKey('bookings', 'id', res.data.id, {
    id: res.data.id, startTime: new Date(end - 3600000).toISOString(), endTime: new Date(end).toISOString(),
    recordingFileId: 'vid-1', recordingFolderId: 'folder-1'
  });
  return { id: res.data.id, token };
}

function on() {
  globalThis.SettingsService.set('meeting_summary_enabled', 'true');
  globalThis.SettingsService.set('meeting_summary_since', new Date(Date.now() - 30 * 86400000).toISOString());
  g.mock.state.scriptProperties.GEMINI_API_KEY = 'test-key';
}

test('an opted-out meeting is saved as such, never summarised, and its video links are emailed at once', () => {
  g.fresh();
  g.meetApiOk();
  const meeting = book('true');
  on();
  const saved = g.rows('bookings').find((row) => row.id === meeting.id);
  assert.equal(String(saved.summaryOptOut), 'true'); // Sheets stores it as TRUE
  assert.equal(g.audit('BOOKING_CREATED')[0].details.includes('"summaryOptOut":true'), true);

  g.mock.state.calls = [];
  const summaries = globalThis.MeetingSummaryService.processPending();
  assert.equal(summaries.checked, 0);
  assert.ok(!g.mock.state.calls.some((call) => call.name === 'UrlFetchApp.fetch' && /generativelanguage/.test(call.args[0])), 'nothing sent to Gemini');

  const mail = globalThis.MeetingReadyMailService.processPending();
  assert.equal(mail.results[0].kind, 'VIDEO_ONLY');
  const sent = g.mock.state.calls.filter((call) => call.name === 'MailApp.sendEmail').map((call) => call.args[0]);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].htmlBody, /ไม่สำเร็จ/, 'no "summary failed" note');

  const mine = globalThis.routeApi('memberBookings', { memberToken: meeting.token });
  assert.equal(mine.data.history.find((item) => item.id === meeting.id).summaryOptOut, true);

  const sessionToken = g.loginAdmin();
  const forced = globalThis.routeApi('adminSummarizeMeeting', { sessionToken, bookingId: meeting.id });
  assert.equal(forced.ok, false);
  assert.match(forced.error.message, /ไม่ต้องสรุปประชุมนี้/);
});

test('without the tick the meeting is summarised as usual; the tick only counts for online meetings', () => {
  g.fresh();
  g.meetApiOk();
  const meeting = book(undefined);
  assert.equal(g.rows('bookings').find((row) => row.id === meeting.id).summaryOptOut, '');
  globalThis.MemberService.setMasterKey(MASTER);
  const token = globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }).data.token;
  const onsite = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({ priority: 'NORMAL', summaryOptOut: 'true' }), { memberToken: token }));
  assert.equal(g.rows('bookings').find((row) => row.id === onsite.data.id).summaryOptOut, '');
});
