'use strict';

// Meeting summary from the recording (Meet's transcript/notes have no Thai): Drive video → Gemini
// Files API (in pieces, over several runs if needed) → Gemini summary → landscape Slides deck with
// charts + Google Doc in the meeting folder → links in the booking lists. Off until enabled.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';
const MiB = 1024 * 1024;

const SUMMARY = {
  overview: 'ทีมทบทวนยอดขายไตรมาส 3 และวางแผนแคมเปญปีใหม่ <script>x</script>',
  participants: ['อาร์ม', 'บอส'],
  topics: [
    { name: 'ยอดขาย Q3', timestamp: '02:10', summary: 'ยอดขายต่ำกว่าเป้า 8%', direction: 'เน้นลูกค้าเก่า', share: 60 },
    { name: 'แคมเปญปีใหม่', timestamp: '25:00', summary: 'โปรโมชันฟอกสีฟัน', direction: 'ทำโฆษณาออนไลน์', share: 40 }
  ],
  decisions: [{ decision: 'อนุมัติงบโฆษณา 50,000 บาท', detail: 'เริ่ม 1 ธ.ค.' }],
  actionItems: [
    { task: 'ทำสื่อโฆษณา', owner: 'บอส', dueDate: '2026-12-05' },
    { task: 'สรุปรายชื่อลูกค้าเก่า', owner: 'อาร์ม', dueDate: '2026-12-03' },
    { task: 'ติดต่อเอเจนซี', owner: 'บอส', dueDate: '' }
  ],
  updates: [{ topic: 'ผลแคมเปญสัปดาห์แรก', when: '2026-12-08', detail: 'รายงานในกลุ่ม' }],
  nextMeeting: { date: '2026-12-10', agenda: ['ติดตามแคมเปญ'] },
  openQuestions: ['จะขยายไปสาขาอื่นไหม'],
  examples: ['ลูกค้ารายหนึ่งกลับมาเพราะได้ส่วนลด'],
  keyNumbers: [{ label: 'งบโฆษณา', value: 50000, unit: 'บาท' }]
};

function signIn() {
  globalThis.MemberService.setMasterKey(MASTER);
  const res = globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER });
  assert.equal(res.ok, true, res.error && res.error.message);
  return res.data.token;
}

function response(code, body, headers, bytes) {
  const textBody = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return {
    getResponseCode: () => code,
    getContentText: () => textBody,
    getHeaders: () => headers || {},
    getContent: () => bytes || Buffer.from('')
  };
}

/** Google Drive + Gemini + Slides, as far as the summary uses them. */
function fakeGoogle(options) {
  const opts = Object.assign({ videoSize: 40 * MiB, processingPolls: 1, generateFails: 0 }, options || {});
  const fake = { chunks: [], slides: [], docs: [], deleted: [], trashed: [], generate: [], geminiPolls: 0, generateCalls: 0 };
  g.meetApiOk({
    handler: (url, params) => {
      const method = String(params.method || 'get').toLowerCase();
      const headers = params.headers || {};
      if (/drive\/v3\/files\/vid-1\?fields=/.test(url)) return response(200, { id: 'vid-1', name: 'Meet.mp4', size: String(opts.videoSize), mimeType: 'video/mp4' });
      if (/drive\/v3\/files\/vid-1\?alt=media/.test(url)) {
        fake.lastRange = headers.Range;
        if (opts.onDownload) opts.onDownload(fake);
        return response(206, '', {}, Buffer.from('video-bytes'));
      }
      if (/upload\/v1beta\/files$/.test(url)) {
        fake.uploadStart = { headers: headers, body: JSON.parse(params.payload) };
        return response(200, {}, { 'x-goog-upload-url': 'https://upload.example/session-1' });
      }
      if (url === 'https://upload.example/session-1') {
        fake.chunks.push({ offset: Number(headers['X-Goog-Upload-Offset']), command: headers['X-Goog-Upload-Command'] });
        if (/finalize/.test(headers['X-Goog-Upload-Command'])) return response(200, { file: { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', state: 'PROCESSING', mimeType: 'video/mp4' } });
        return response(200, '');
      }
      if (/v1beta\/files\/abc$/.test(url) && method === 'delete') { fake.deleted.push('files/abc'); return response(200, {}); }
      if (/v1beta\/files\/abc$/.test(url)) {
        fake.geminiPolls += 1;
        const details = { name: 'files/abc', uri: 'https://generativelanguage.googleapis.com/v1beta/files/abc', mimeType: 'video/mp4', state: fake.geminiPolls <= opts.processingPolls ? 'PROCESSING' : 'ACTIVE' };
        if (opts.durationSeconds) details.videoMetadata = { videoDuration: opts.durationSeconds + 's' };
        return response(200, details);
      }
      if (/:generateContent$/.test(url)) {
        fake.generateCalls += 1;
        fake.generate.push(JSON.parse(params.payload));
        fake.models = (fake.models || []).concat([decodeURIComponent(url.split('/models/')[1].split(':')[0])]);
        if (opts.quota && opts.quota(fake.models[fake.models.length - 1], fake)) return response(429, 'RESOURCE_EXHAUSTED: quota');
        fake.geminiKey = headers['x-goog-api-key'];
        if (fake.generateCalls <= opts.generateFails) return response(503, 'overloaded');
        return response(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(opts.summary || SUMMARY) }] } }] });
      }
      if (/drive\/v3\/files\?supportsAllDrives=true&fields=id,webViewLink/.test(url)) {
        const body = JSON.parse(params.payload);
        fake.slidesFile = body;
        return response(200, { id: 'deck-' + (fake.slides.length + 1), webViewLink: 'https://docs.google.com/presentation/d/deck-' + (fake.slides.length + 1) + '/edit' });
      }
      if (/slides\.googleapis\.com\/v1\/presentations\/deck-\d+$/.test(url)) return response(200, { slides: [{ objectId: 'p' }] });
      if (/slides\.googleapis\.com\/v1\/presentations\/deck-\d+:batchUpdate$/.test(url)) {
        fake.slides.push(JSON.parse(params.payload).requests);
        return response(200, { replies: [] });
      }
      if (/upload\/drive\/v3\/files\?uploadType=multipart/.test(url)) {
        fake.docs.push(Buffer.from(params.payload).toString('utf8'));
        return response(200, { id: 'doc-' + fake.docs.length, webViewLink: 'https://docs.google.com/document/d/doc-' + fake.docs.length + '/edit' });
      }
      if (/drive\/v3\/files\/[^/?]+\?supportsAllDrives=true$/.test(url) && method === 'patch') { fake.trashed.push(url); return response(200, {}); }
      if (/conferenceRecords\?filter=/.test(url)) return response(200, { conferenceRecords: [] });
      return null;
    }
  });
  return fake;
}

/** An online meeting that ended `endedMinutesAgo` ago with its recording filed (vid-1). */
function pastMeeting(endedMinutesAgo, overrides) {
  const token = signIn();
  const res = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({
    priority: 'HIGH', meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมยอดขาย', attendeeEmails: ['boss@gmail.com']
  }), { memberToken: token }));
  assert.equal(res.ok, true, res.error && res.error.message);
  const end = Date.now() - endedMinutesAgo * 60000;
  globalThis.DatabaseService.upsertByKey('bookings', 'id', res.data.id, Object.assign({
    id: res.data.id,
    startTime: new Date(end - 60 * 60000).toISOString(),
    endTime: new Date(end).toISOString(),
    recordingFileId: 'vid-1'
  }, overrides || {}));
  return { id: res.data.id, token };
}

function enable() {
  globalThis.SettingsService.set('meeting_summary_enabled', 'true');
  globalThis.SettingsService.set('meeting_summary_since', new Date(Date.now() - 30 * 86400000).toISOString());
  g.mock.state.scriptProperties.GEMINI_API_KEY = 'test-gemini-key';
}

function summaryRow(id) {
  return g.rows('meeting_summaries').find((row) => row.bookingId === id);
}

test('off by default: nothing is sent to Gemini', () => {
  g.fresh();
  const fake = fakeGoogle();
  pastMeeting(30);
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'feature_disabled');
  assert.equal(fake.generateCalls, 0);
  globalThis.SettingsService.set('meeting_summary_enabled', 'true');
  assert.equal(globalThis.MeetingSummaryService.processPending().reason, 'missing_GEMINI_API_KEY');
});

test('the recording is summarised into a landscape deck with charts and a Doc in the meeting folder', () => {
  g.fresh();
  const fake = fakeGoogle();
  const meeting = pastMeeting(30);
  enable();
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.results[0].status, 'DONE', JSON.stringify(result));

  // video copied in 16 MiB pieces, the last one finalises the upload
  assert.deepEqual(fake.chunks.map((chunk) => chunk.offset), [0, 16 * MiB, 32 * MiB]);
  assert.deepEqual(fake.chunks.map((chunk) => chunk.command), ['upload', 'upload', 'upload, finalize']);
  assert.equal(fake.uploadStart.headers['X-Goog-Upload-Header-Content-Length'], String(40 * MiB));

  // Gemini got the video (few frames, low resolution) and a Thai prompt with a JSON schema
  const request = fake.generate[0];
  assert.equal(fake.geminiKey, 'test-gemini-key');
  assert.equal(request.contents[0].parts[0].fileData.fileUri, 'https://generativelanguage.googleapis.com/v1beta/files/abc');
  assert.equal(request.contents[0].parts[0].videoMetadata.fps, 0.05);
  assert.equal(request.contents[0].parts[0].videoMetadata.startOffset, undefined, 'a 1-hour meeting is sent whole');
  assert.match(request.contents[0].parts[1].text, /ภาษาไทย/);
  assert.match(request.contents[0].parts[1].text, /ประชุมยอดขาย/);
  assert.equal(request.generationConfig.responseMimeType, 'application/json');
  assert.equal(request.generationConfig.mediaResolution, 'MEDIA_RESOLUTION_LOW');

  // the deck: in the meeting folder, old blank slide removed, tables and bar charts drawn
  const booking = g.rows('bookings').find((row) => row.id === meeting.id);
  assert.ok(booking.recordingFolderId, 'the meeting folder is created and remembered');
  assert.deepEqual(fake.slidesFile.parents, [booking.recordingFolderId]);
  assert.equal(fake.slidesFile.mimeType, 'application/vnd.google-apps.presentation');
  const requests = fake.slides[0];
  assert.ok(requests.some((item) => item.deleteObject && item.deleteObject.objectId === 'p'));
  const slideCount = requests.filter((item) => item.createSlide).length;
  assert.ok(slideCount >= 8, 'slides: ' + slideCount);
  const texts = requests.filter((item) => item.insertText).map((item) => item.insertText.text).join('\n');
  ['ประชุมยอดขาย', 'ยอดขาย Q3', 'เน้นลูกค้าเก่า', 'อนุมัติงบโฆษณา 50,000 บาท', 'ทำสื่อโฆษณา', '2026-12-10', 'จะขยายไปสาขาอื่นไหม', '60%', '2 งาน']
    .forEach((expected) => assert.ok(texts.includes(expected), 'deck shows ' + expected));
  assert.ok(requests.some((item) => item.createTable));
  assert.ok(requests.filter((item) => item.createShape && item.createShape.shapeType === 'RECTANGLE').length >= 5, 'bars are drawn');

  // the Doc: Thai text, escaped, with a link to the deck
  const doc = fake.docs[0];
  assert.match(doc, /application\/vnd\.google-apps\.document/);
  assert.match(doc, /สรุปประชุม: ประชุมยอดขาย/);
  assert.match(doc, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(doc, /<script>x<\/script>/);
  assert.match(doc, /deck-1/);

  // the Gemini copy of the video is deleted; the result is recorded
  assert.deepEqual(fake.deleted, ['files/abc']);
  const row = summaryRow(meeting.id);
  assert.equal(row.status, 'DONE');
  assert.equal(row.slidesUrl, 'https://docs.google.com/presentation/d/deck-1/edit');
  assert.equal(row.docUrl, 'https://docs.google.com/document/d/doc-1/edit');
  assert.equal(row.sourceKind, 'VIDEO');
  assert.equal(row.uploadUrl, '');
  assert.ok(g.audit('MEETING_SUMMARY_CREATED').length === 1);

  // links in "my bookings" and the admin list
  const mine = globalThis.routeApi('memberBookings', { memberToken: meeting.token });
  const item = mine.data.history.find((entry) => entry.id === meeting.id);
  assert.equal(item.summarySlidesUrl, row.slidesUrl);
  assert.equal(item.summaryDocUrl, row.docUrl);
  const admin = globalThis.routeApi('adminBookings', { sessionToken: g.loginAdmin() });
  assert.equal(admin.data.find((entry) => entry.id === meeting.id).summarySlidesUrl, row.slidesUrl);

  // done meetings are not summarised again
  assert.equal(globalThis.MeetingSummaryService.processPending().checked, 0);
});

test('a big video is copied over several runs, continuing where the last run stopped', () => {
  g.fresh();
  const realNow = Date.now;
  let jump = 0;
  const fake = fakeGoogle({ onDownload: (state) => { if (state.chunks.length === 0) jump = 10 * 60000; } });
  const meeting = pastMeeting(30);
  enable();
  Date.now = () => realNow() + jump;
  try {
    const first = globalThis.MeetingSummaryService.processPending();
    assert.equal(first.results[0].status, 'UPLOADING');
    assert.equal(summaryRow(meeting.id).status, 'UPLOADING');
    assert.equal(Number(summaryRow(meeting.id).uploadOffset), 16 * MiB);
  } finally {
    Date.now = realNow;
  }
  const second = globalThis.MeetingSummaryService.processPending();
  assert.equal(second.results[0].status, 'DONE', JSON.stringify(second));
  assert.deepEqual(fake.chunks.map((chunk) => chunk.offset), [0, 16 * MiB, 32 * MiB]);
  assert.equal(fake.uploadStart.body.file.display_name, 'meeting-' + meeting.id);
});

test('no recording two days after the meeting (and no Meet text): it stops looking', () => {
  g.fresh();
  const fake = fakeGoogle();
  const waiting = pastMeeting(30, { recordingFileId: '' });
  enable();
  assert.equal(globalThis.MeetingSummaryService.processPending().results[0].status, 'WAITING');
  globalThis.DatabaseService.upsertByKey('bookings', 'id', waiting.id, {
    id: waiting.id, startTime: new Date(Date.now() - 3 * 86400000 - 3600000).toISOString(), endTime: new Date(Date.now() - 3 * 86400000).toISOString()
  });
  assert.equal(globalThis.MeetingSummaryService.processPending().results[0].status, 'NO_SOURCE');
  assert.equal(globalThis.MeetingSummaryService.processPending().checked, 0);
  assert.equal(fake.generateCalls, 0);
});

test('Gemini errors are retried on later runs, then given up; the admin button tries again', () => {
  g.fresh();
  const fake = fakeGoogle({ generateFails: 3, processingPolls: 0 });
  const meeting = pastMeeting(30);
  enable();
  ['ERROR', 'ERROR', 'FAILED'].forEach((expected) => {
    const result = globalThis.MeetingSummaryService.processPending();
    assert.equal(result.results[0].status, expected);
  });
  assert.match(summaryRow(meeting.id).error, /Gemini API 503/);
  assert.equal(fake.chunks.filter((chunk) => /finalize/.test(chunk.command)).length, 1, 'the video was sent once for the retries');
  assert.equal(globalThis.MeetingSummaryService.processPending().checked, 0, 'given up');
  assert.equal(g.audit('MEETING_SUMMARY_FAILED').length, 3);

  const sessionToken = g.loginAdmin();
  const retry = globalThis.routeApi('adminSummarizeMeeting', { sessionToken, bookingId: meeting.id });
  assert.equal(retry.ok, true, retry.error && retry.error.message);
  assert.equal(retry.data.status, 'DONE');
  assert.equal(fake.generateCalls, 4);
});

test('a video over 2 GB is refused with a clear reason', () => {
  g.fresh();
  fakeGoogle({ videoSize: 3 * 1024 * MiB });
  const meeting = pastMeeting(30);
  enable();
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.results[0].status, 'ERROR');
  assert.match(summaryRow(meeting.id).error, /2 GB/);
});

test('the admin button refuses meetings that have not ended, and needs the API key', () => {
  g.fresh();
  fakeGoogle();
  const sessionToken = g.loginAdmin();
  const token = signIn();
  const upcoming = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({ priority: 'LOW', meetingType: 'ONLINE', roomId: 'ONLINE', attendeeEmails: ['x@gmail.com'] }), { memberToken: token }));
  const noKey = globalThis.routeApi('adminSummarizeMeeting', { sessionToken, bookingId: upcoming.data.id });
  assert.match(noKey.error.message, /GEMINI_API_KEY/);
  enable();
  const early = globalThis.routeApi('adminSummarizeMeeting', { sessionToken, bookingId: upcoming.data.id });
  assert.match(early.error.message, /ยังไม่จบ/);
});

test('the setting is saved from the admin page and the 15-minute trigger runs the summaries after the recordings', () => {
  g.fresh();
  fakeGoogle();
  const sessionToken = g.loginAdmin();
  const saved = globalThis.routeApi('adminUpdateFeatureSettings', { sessionToken, meetingSummaryEnabled: true, meetAutoEndMinutes: 10 });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.meetingSummaryEnabled, true);
  assert.equal(saved.data.meetingSummaryReady, false);
  const run = globalThis.syncMeetRecordings();
  assert.ok(run.summaries, 'summaries ran with the recordings');
  assert.equal(run.summaries.ok, true);
});

test('a 3-hour meeting is summarised in two 90-minute pieces (spaced for the free quota) and merged', () => {
  g.fresh();
  const fake = fakeGoogle({ durationSeconds: 3 * 3600, processingPolls: 0, videoSize: 20 * MiB });
  const meeting = pastMeeting(30);
  enable();
  g.mock.state.sleeps = [];
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.results[0].status, 'DONE', JSON.stringify(result));
  assert.equal(fake.generate.length, 3, 'two pieces + one merge');
  const [first, second, merged] = fake.generate;
  assert.deepEqual([first.contents[0].parts[0].videoMetadata.startOffset, first.contents[0].parts[0].videoMetadata.endOffset], ['0s', '5400s']);
  assert.deepEqual([second.contents[0].parts[0].videoMetadata.startOffset, second.contents[0].parts[0].videoMetadata.endOffset], ['5400s', '10800s']);
  assert.match(first.contents[0].parts[1].text, /ช่วงที่ 1 จาก 2/);
  assert.match(second.contents[0].parts[1].text, /ช่วงที่ 2 จาก 2/);
  assert.equal(merged.contents[0].parts.length, 1, 'the merge sends text only');
  assert.match(merged.contents[0].parts[0].text, /=== ช่วงที่ 2 ===/);
  assert.ok(g.mock.state.sleeps.some((ms) => ms > 0), 'waited between the two video calls');
  assert.equal(summaryRow(meeting.id).sourceKind, 'VIDEOx2');
  assert.equal(g.rows('meeting_summary_parts').length, 0, 'the pieces are cleared once merged');
});

test('a short tail joins the last piece (3 h 10 min = 2 calls + merge, not 3)', () => {
  g.fresh();
  const fake = fakeGoogle({ durationSeconds: 3 * 3600 + 600, processingPolls: 0, videoSize: 20 * MiB });
  pastMeeting(30);
  enable();
  assert.equal(globalThis.MeetingSummaryService.processPending().results[0].status, 'DONE');
  const offsets = fake.generate.map((request) => request.contents[0].parts[0].videoMetadata).filter(Boolean).map((meta) => meta.startOffset + '-' + meta.endOffset);
  assert.deepEqual(offsets, ['0s-5400s', '5400s-11400s']);
});

test('a long meeting continues piece by piece across runs when a run has no time left', () => {
  g.fresh();
  const realNow = Date.now;
  let jump = 0;
  const fake = fakeGoogle({ durationSeconds: 3 * 3600, processingPolls: 0, videoSize: 20 * MiB });
  const meeting = pastMeeting(30);
  enable();
  // the first piece takes the run past its time budget
  const realFetch = globalThis.UrlFetchApp.fetch;
  globalThis.UrlFetchApp.fetch = (url, params) => {
    const answer = realFetch(url, params);
    if (/:generateContent$/.test(url) && fake.generateCalls === 1) jump = 3.9 * 60000;
    return answer;
  };
  Date.now = () => realNow() + jump;
  try {
    const first = globalThis.MeetingSummaryService.processPending();
    assert.equal(first.results[0].status, 'SUMMARIZING', JSON.stringify(first));
    assert.equal(first.results[0].piecesDone, 1);
    assert.equal(g.rows('meeting_summary_parts').length, 1, 'piece 1 is kept');
  } finally {
    Date.now = realNow;
    globalThis.UrlFetchApp.fetch = realFetch;
  }
  const second = globalThis.MeetingSummaryService.processPending();
  assert.equal(second.results[0].status, 'DONE', JSON.stringify(second));
  assert.equal(fake.generateCalls, 3, 'piece 1 was not sent again');
  assert.equal(fake.chunks.filter((chunk) => /finalize/.test(chunk.command)).length, 1, 'the video was uploaded once');
  assert.equal(summaryRow(meeting.id).status, 'DONE');
});

test('free quota used up: the fallback model answers; if it is used up too, the meeting waits (not an error)', () => {
  g.fresh();
  let flashLiteFull = false;
  const fake = fakeGoogle({ processingPolls: 0, quota: (modelId) => modelId === 'gemini-3.6-flash' || (flashLiteFull && modelId === 'gemini-3.5-flash-lite') });
  const meeting = pastMeeting(30);
  enable();
  const done = globalThis.MeetingSummaryService.processPending();
  assert.equal(done.results[0].status, 'DONE', JSON.stringify(done));
  assert.deepEqual(fake.models, ['gemini-3.6-flash', 'gemini-3.5-flash-lite']);
  assert.equal(summaryRow(meeting.id).model, 'gemini-3.5-flash-lite');

  // a second meeting while both quotas are used up
  flashLiteFull = true;
  const other = pastMeeting(25);
  globalThis.DatabaseService.upsertByKey('bookings', 'id', other.id, { id: other.id, recordingFileId: 'vid-1' });
  const waiting = globalThis.MeetingSummaryService.processPending();
  assert.equal(waiting.results[0].status, 'QUOTA');
  assert.equal(Number(summaryRow(other.id).attempts || 0), 0, 'not counted as a failed attempt');
  assert.equal(g.audit('MEETING_SUMMARY_FAILED').length, 0);
  flashLiteFull = false;
  const later = globalThis.MeetingSummaryService.processPending();
  assert.equal(later.results[0].status, 'DONE', JSON.stringify(later));
});

test('the admin pastes the key: checked with Google, models picked from what the key can use, key never logged', () => {
  g.fresh();
  const sessionToken = g.loginAdmin();
  const good = 'AQ.Ab8TESTKEY_1234567890-abcdefghijk.xyz'; // the newer key format has dots
  g.mock.state.urlFetchHandler = (url, params) => {
    if (!/v1beta\/models\?pageSize=/.test(url)) return null;
    if (params.headers['x-goog-api-key'] !== good) return { code: 400, body: 'API key not valid' };
    return { code: 200, body: { models: [
      { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] }
    ] } };
  };
  const bad = globalThis.routeApi('adminSetGeminiKey', { sessionToken, apiKey: 'AIzaSyWRONGKEY_000000000000000000000' });
  assert.equal(bad.ok, false);
  assert.match(bad.error.message, /ไม่รับ API key/);
  assert.equal(g.mock.state.scriptProperties.GEMINI_API_KEY, undefined);

  const saved = globalThis.routeApi('adminSetGeminiKey', { sessionToken, apiKey: '  ' + good + ' ' });
  assert.equal(saved.ok, true, saved.error && saved.error.message);
  assert.equal(g.mock.state.scriptProperties.GEMINI_API_KEY, good);
  // gemini-3.6-flash is not offered to this key → the newest Flash it can use; the Flash-Lite default is kept
  assert.equal(saved.data.model, 'gemini-3.8-flash');
  assert.equal(saved.data.fallbackModel, 'gemini-3.5-flash-lite');
  assert.equal(globalThis.SettingsService.get('meeting_summary_model'), 'gemini-3.8-flash');
  assert.equal(globalThis.routeApi('adminFeatureSettings', { sessionToken }).data.meetingSummaryReady, true);
  assert.ok(!JSON.stringify(g.rows('audit_logs')).includes(good), 'the key is never written to the audit log');
  assert.ok(!JSON.stringify(g.rows('audit_logs')).includes('WRONGKEY'), 'not even a wrong one');

  const removed = globalThis.routeApi('adminSetGeminiKey', { sessionToken, apiKey: '' });
  assert.equal(removed.data.removed, true);
  assert.equal(g.mock.state.scriptProperties.GEMINI_API_KEY, undefined);
});

test('meetings that started before the feature went live are never summarised', () => {
  g.fresh();
  const fake = fakeGoogle({ processingPolls: 0 });
  const old = pastMeeting(30);
  enable();
  // the feature went live after this meeting started
  globalThis.SettingsService.set('meeting_summary_since', new Date(Date.now() - 20 * 60000).toISOString());
  const result = globalThis.MeetingSummaryService.processPending();
  assert.equal(result.checked, 0);
  assert.equal(fake.generateCalls, 0);
  assert.equal(fake.chunks.length, 0, 'nothing uploaded');
  assert.equal(g.rows('meeting_summaries').length, 0);
  assert.ok(old.id);
});

test('turning the feature on from the admin page starts the summaries from that moment', () => {
  g.fresh();
  const sessionToken = g.loginAdmin();
  globalThis.SettingsService.set('meeting_summary_enabled', 'false');
  const before = Date.now();
  globalThis.routeApi('adminUpdateFeatureSettings', { sessionToken, meetingSummaryEnabled: true, meetAutoEndMinutes: 10 });
  const since = new Date(globalThis.SettingsService.get('meeting_summary_since')).getTime();
  assert.ok(since >= before - 1000);
  // saving again while it is on keeps the date
  globalThis.SettingsService.set('meeting_summary_since', '2026-01-01T00:00:00.000Z');
  globalThis.routeApi('adminUpdateFeatureSettings', { sessionToken, meetingSummaryEnabled: true, meetAutoEndMinutes: 10 });
  assert.equal(globalThis.SettingsService.get('meeting_summary_since'), '2026-01-01T00:00:00.000Z');
});
