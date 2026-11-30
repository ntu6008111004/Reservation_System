'use strict';

// The meeting summary on the page: links in "my bookings" and the admin list, the admin toggle
// with its readiness hint, and the admin "summarise from the video" button.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g } = require('../helpers/ui');

function pastOnlineBooking(memberId) {
  const end = Date.now() - 60 * 60000;
  globalThis.DatabaseService.appendObject('bookings', {
    id: 'past-1', status: 'CONFIRMED', roomId: 'ONLINE', roomName: 'Online Meeting', title: 'ประชุมยอดขาย',
    requesterName: 'อาร์ม', requesterEmail: 'tsmile.hr@gmail.com', memberId: memberId || '',
    startTime: new Date(end - 3600000).toISOString(), endTime: new Date(end).toISOString(),
    meetingType: 'ONLINE', meetUrl: 'https://meet.google.com/abc-defg-hij', meetCode: 'abc-defg-hij', calendarId: 'system@example.com',
    department: 'บริหารสำนักงาน', priority: 'NORMAL', recordingFileId: 'vid-1', recordingFolderId: 'folder-9'
  });
  globalThis.DatabaseService.appendObject('meeting_summaries', {
    bookingId: 'past-1', status: 'DONE',
    slidesUrl: 'https://docs.google.com/presentation/d/deck-1/edit',
    docUrl: 'https://docs.google.com/document/d/doc-1/edit',
    notebookUrl: 'javascript:alert(1)'
  });
}

test('"my bookings" links to the summary deck and Doc (only Google links)', async () => {
  const app = await openApp();
  await app.loginMember();
  const member = g.rows('members').find((row) => row.email === 'tsmile.hr@gmail.com');
  pastOnlineBooking(member.id);
  await app.click('.tab-button[data-tab="mine"]');
  const links = app.$$('#myHistoryList a').map((a) => [a.textContent.trim(), a.getAttribute('href')]);
  assert.ok(links.some(([label, href]) => /สไลด์สรุปประชุม/.test(label) && href === 'https://docs.google.com/presentation/d/deck-1/edit'), JSON.stringify(links));
  assert.ok(links.some(([label, href]) => /เอกสารสรุปประชุม/.test(label) && href === 'https://docs.google.com/document/d/doc-1/edit'));
  assert.ok(!links.some(([, href]) => /javascript:/.test(href)), 'a non-Google link is never shown');
  app.close();
});

test('admins see the toggle with what is missing, the links and the summarise button', async () => {
  const app = await openApp();
  pastOnlineBooking('');
  globalThis.SettingsService.set('meeting_summary_enabled', 'true');
  await app.loginAdmin();
  assert.equal(app.$('#meetingSummaryToggle').checked, true);
  assert.match(app.text('#meetingSummaryHint'), /GEMINI_API_KEY/);
  assert.equal(app.$$('.admin-summarize-meeting').length, 0, 'no button until the key is set');
  app.close();

  g.mock.state.scriptProperties.GEMINI_API_KEY = 'test-key';
  const again = await openApp({ fresh: false });
  await again.loginAdmin();
  assert.match(again.text('#meetingSummaryHint'), /พร้อมใช้/);
  await again.click('#adminBookingsButton');
  assert.ok(again.$$('#adminBookingTableBody a').some((a) => /สไลด์สรุปประชุม/.test(a.textContent)));
  const button = again.$('.admin-summarize-meeting');
  assert.ok(button, 'the summarise button is shown for an ended online meeting');
  again.override('adminSummarizeMeeting', { response: { ok: true, data: { status: 'DONE', slidesUrl: 'https://docs.google.com/presentation/d/deck-2/edit' } } });
  await again.click(button);
  assert.equal(again.result().title, 'สรุปประชุมเสร็จแล้ว');
  assert.match(again.result().message, /deck-2/);
  const call = again.calls.find((item) => item.action === 'adminSummarizeMeeting');
  assert.equal(call.data.bookingId, 'past-1');
  again.close();
});
