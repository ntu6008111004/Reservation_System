'use strict';

// One email per online meeting once the video and its summary are ready (owner's request,
// 30 Nov 2026), and work on meetings from before the summaries went live is dropped.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';
const SUMMARY = {
  overview: 'สรุปแผนการตลาด <b>ไตรมาส 1</b>',
  topics: [{ name: 'การตลาด', summary: 'ย้ายงบไปโซเชียล', share: 100 }],
  decisions: [{ decision: 'อนุมัติงบ 180,000 บาท' }],
  actionItems: [{ task: 'ทำคอนเทนต์', owner: 'บอส', dueDate: '2026-12-15' }],
  openQuestions: [],
  nextMeeting: { date: '2027-01-08', agenda: ['ติดตามแคมเปญ'] }
};

function signIn() {
  globalThis.MemberService.setMasterKey(MASTER);
  return globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }).data.token;
}

function meeting(endedMinutesAgo, extra) {
  const token = signIn();
  const res = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({
    priority: 'NORMAL', meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมการตลาด',
    requesterEmail: 'tsmile.hr@gmail.com', attendeeEmails: ['boss@gmail.com', 'ae@gmail.com']
  }), { memberToken: token }));
  assert.equal(res.ok, true, res.error && res.error.message);
  const end = Date.now() - endedMinutesAgo * 60000;
  globalThis.DatabaseService.upsertByKey('bookings', 'id', res.data.id, Object.assign({
    id: res.data.id,
    startTime: new Date(end - 3600000).toISOString(),
    endTime: new Date(end).toISOString(),
    recordingFileId: 'vid-1',
    recordingFolderId: 'folder-77',
    recordingSyncedAt: new Date(end + 10 * 60000).toISOString()
  }, extra || {}));
  return res.data.id;
}

function summaryOn(sinceMsAgo) {
  globalThis.SettingsService.set('meeting_summary_enabled', 'true');
  globalThis.SettingsService.set('meeting_summary_since', new Date(Date.now() - (sinceMsAgo || 30 * 86400000)).toISOString());
  g.mock.state.scriptProperties.GEMINI_API_KEY = 'test-key';
}

function setSummary(id, fields) {
  globalThis.DatabaseService.upsertByKey('meeting_summaries', 'bookingId', id, Object.assign({ bookingId: id }, fields));
}

const mails = () => g.mock.state.calls.filter((call) => call.name === 'MailApp.sendEmail').map((call) => call.args[0]);

test('one email, after the summary is done, to the booker and co-hosts with every link', () => {
  g.fresh();
  const id = meeting(40);
  summaryOn();
  g.mock.state.calls = [];
  // summary still running → no email yet
  setSummary(id, { status: 'PROCESSING' });
  assert.equal(globalThis.MeetingReadyMailService.processPending().results[0].status, 'WAITING_FOR_SUMMARY');
  assert.equal(mails().length, 0);

  setSummary(id, { status: 'DONE', slidesUrl: 'https://docs.google.com/presentation/d/deck-1/edit', docUrl: 'https://docs.google.com/document/d/doc-1/edit', summaryJson: JSON.stringify(SUMMARY) });
  const result = globalThis.MeetingReadyMailService.processPending();
  assert.equal(result.results[0].status, 'SENT');
  assert.equal(result.results[0].kind, 'FULL');
  const [mail] = mails();
  assert.equal(mail.to, 'tsmile.hr@gmail.com,boss@gmail.com,ae@gmail.com');
  assert.match(mail.subject, /^สรุปประชุม: ประชุมการตลาด/);
  ['deck-1', 'doc-1', 'drive.google.com/file/d/vid-1', 'drive.google.com/drive/folders/folder-77', 'อนุมัติงบ 180,000 บาท', 'ทำคอนเทนต์ — บอส (กำหนด 2026-12-15)', '2027-01-08']
    .forEach((text) => assert.ok(mail.htmlBody.includes(text), 'html has ' + text));
  assert.ok(mail.htmlBody.includes('&lt;b&gt;ไตรมาส 1&lt;/b&gt;'), 'summary text is escaped');
  assert.match(mail.body, /สไลด์สรุปประชุม \(มีกราฟ\): https:\/\/docs\.google\.com\/presentation\/d\/deck-1\/edit/);
  assert.equal(g.rows('meeting_notifications')[0].kind, 'FULL');

  // never twice
  g.mock.state.calls = [];
  assert.equal(globalThis.MeetingReadyMailService.processPending().checked, 0);
  assert.equal(mails().length, 0);
});

test('summary failed or summaries off → the video links alone, still once', () => {
  g.fresh();
  const failed = meeting(40);
  summaryOn();
  setSummary(failed, { status: 'FAILED' });
  g.mock.state.calls = [];
  globalThis.MeetingReadyMailService.processPending();
  assert.equal(mails().length, 1);
  assert.match(mails()[0].subject, /^วิดีโอประชุม:/);
  assert.match(mails()[0].htmlBody, /สรุปประชุมนี้ไม่สำเร็จ/);

  g.fresh();
  meeting(40);
  globalThis.SettingsService.set('meeting_summary_enabled', 'false');
  globalThis.SettingsService.set('meeting_summary_since', new Date(Date.now() - 30 * 86400000).toISOString());
  g.mock.state.calls = [];
  globalThis.MeetingReadyMailService.processPending();
  assert.equal(mails().length, 1);
  assert.doesNotMatch(mails()[0].htmlBody, /ไม่สำเร็จ/);
});

test('a summary that never comes: the video is sent alone after a day', () => {
  g.fresh();
  const id = meeting(26 * 60);
  summaryOn();
  setSummary(id, { status: 'QUOTA' });
  g.mock.state.calls = [];
  const result = globalThis.MeetingReadyMailService.processPending();
  assert.equal(result.results[0].kind, 'VIDEO_ONLY');
});

test('no email for meetings before the summaries went live, without a video, or when only admins may open the files', () => {
  g.fresh();
  meeting(40);
  summaryOn(10 * 60000); // went live 10 minutes ago, after this meeting started
  g.mock.state.calls = [];
  assert.equal(globalThis.MeetingReadyMailService.processPending().checked, 0);

  g.fresh();
  meeting(40, { recordingFileId: '' });
  summaryOn();
  assert.equal(globalThis.MeetingReadyMailService.processPending().checked, 0);

  g.fresh();
  const id = meeting(40);
  summaryOn();
  setSummary(id, { status: 'DONE', summaryJson: JSON.stringify(SUMMARY) });
  globalThis.SettingsService.set('meet_recordings_admin_only', 'true');
  g.mock.state.calls = [];
  assert.equal(globalThis.MeetingReadyMailService.processPending().results[0].status, 'SKIPPED_ADMIN_ONLY');
  assert.equal(mails().length, 0);
});

test('a failed send is tried again on the next run; the admin can switch the emails off', () => {
  g.fresh();
  const id = meeting(40);
  summaryOn();
  setSummary(id, { status: 'DONE', summaryJson: JSON.stringify(SUMMARY) });
  g.mock.failNext('MailApp.sendEmail', 'Service invoked too many times');
  assert.equal(globalThis.MeetingReadyMailService.processPending().results[0].status, 'ERROR');
  assert.equal(g.rows('meeting_notifications').length, 0);
  assert.equal(globalThis.MeetingReadyMailService.processPending().results[0].status, 'SENT');

  g.fresh();
  meeting(40);
  const sessionToken = g.loginAdmin();
  const saved = globalThis.routeApi('adminUpdateFeatureSettings', { sessionToken, meetingReadyEmailEnabled: false, meetAutoEndMinutes: 10 });
  assert.equal(saved.data.meetingReadyEmailEnabled, false);
  assert.equal(globalThis.MeetingReadyMailService.processPending().skipped, true);
});

test('work already started on a meeting from before the go-live date is cancelled and marked SKIPPED', () => {
  g.fresh();
  const id = meeting(40);
  summaryOn(10 * 60000);
  setSummary(id, { status: 'UPLOADING', uploadUrl: 'https://upload.example/old-session', uploadOffset: 100663296, videoSize: 632808932 });
  const cancels = [];
  g.mock.state.urlFetchHandler = (url, params) => {
    if (url === 'https://upload.example/old-session') {
      cancels.push(params.headers['X-Goog-Upload-Command']);
      return { code: 200, body: '' };
    }
    return { code: 404, body: 'not mocked' };
  };
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.checked || 0, 0);
  assert.deepEqual(cancels, ['cancel']);
  const row = g.rows('meeting_summaries')[0];
  assert.equal(row.status, 'SKIPPED');
  assert.equal(row.uploadUrl, '');
  assert.ok(g.audit('MEETING_SUMMARY_SKIPPED').length === 1);
  // and it stays skipped
  cancels.length = 0;
  globalThis.MeetingSummaryService.processPending();
  assert.deepEqual(cancels, []);
});

test('the recordings trigger runs the ready emails too', () => {
  g.fresh();
  const run = globalThis.syncMeetRecordings();
  assert.ok(run.readyEmails && run.readyEmails.ok, JSON.stringify(run));
});
