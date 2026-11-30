'use strict';

// Saved contacts (people invited before), the required booker email for online meetings, and the
// per-meeting recordings folder shared view-only with the booker and co-hosts.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';

function api(action, data) {
  return globalThis.routeApi(action, data || {});
}

function ok(response) {
  assert.equal(response.ok, true, response.error && response.error.message);
  return response.data;
}

function signIn(email) {
  globalThis.MemberService.setMasterKey(MASTER);
  return ok(api('memberLogin', { email: email || 'tsmile.hr@gmail.com', password: MASTER })).token;
}

function bookOnline(token, overrides) {
  return api('createBooking', Object.assign(g.bookingInput(Object.assign({ meetingType: 'ONLINE', roomId: 'ONLINE', priority: 'NORMAL', attendeeEmails: ['a@gmail.com'] }, overrides || {})), { memberToken: token }));
}

function isoMinutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60000).toISOString();
}

test.describe('saved contacts', () => {
  test.beforeEach(() => { g.fresh(); g.meetApiOk(); });

  test('emails used as co-hosts are saved once, with the name typed the first time', () => {
    const token = signIn();
    ok(bookOnline(token, { attendeeEmails: ['Somchai@Gmail.com', 'malee@gmail.com'], attendeeNames: { 'somchai@gmail.com': 'สมชาย ใจดี', 'bad email': 'x' } }));
    ok(bookOnline(token, { attendeeEmails: ['somchai@gmail.com'], startTime: g.future(2, 10), endTime: g.future(2, 11) }));
    const rows = g.rows('contacts');
    assert.equal(rows.length, 2);
    const somchai = rows.find((row) => row.email === 'somchai@gmail.com');
    assert.equal(somchai.name, 'สมชาย ใจดี', 'a later booking without a name keeps the saved one');
    assert.equal(Number(somchai.useCount), 2);
    assert.equal(rows.find((row) => row.email === 'malee@gmail.com').name, '');
    assert.match(somchai.addedBy, /tsmile\.hr@gmail\.com/);
  });

  test('the list is shared by every booking account, newest first, and includes the booking accounts by name', () => {
    const arm = signIn('tsmile.hr@gmail.com');
    ok(bookOnline(arm, { attendeeEmails: ['old@gmail.com'], startTime: g.future(1, 9), endTime: g.future(1, 10) }));
    const ae = signIn('acc.vamdt@gmail.com');
    ok(bookOnline(ae, { attendeeEmails: ['new@gmail.com'], attendeeNames: { 'new@gmail.com': 'คนใหม่' }, startTime: g.future(3, 9), endTime: g.future(3, 10) }));
    const list = ok(api('contacts', { memberToken: arm }));
    assert.deepEqual(list.slice(0, 2).map((item) => item.email).sort(), ['new@gmail.com', 'old@gmail.com']);
    const boss = list.find((item) => item.email === 'tsmile.official.manager@gmail.com');
    assert.equal(boss.name, 'นายพรชัย นันทะปารียอง (บอส)');
    assert.equal(boss.account, true);
    assert.equal(list.find((item) => item.email === 'new@gmail.com').name, 'คนใหม่');
    // admins see it too; nobody else
    ok(api('contacts', { sessionToken: g.loginAdmin() }));
    assert.equal(api('contacts', {}).ok, false);
    assert.equal(api('contacts', { memberToken: 'nope' }).ok, false);
  });

  test('adding co-hosts to an existing booking saves the new ones (and their names)', () => {
    const token = signIn();
    const booking = ok(bookOnline(token));
    ok(api('memberUpdateAttendees', { memberToken: token, bookingId: booking.id, attendeeEmails: ['a@gmail.com', 'late@gmail.com'], attendeeNames: { 'late@gmail.com': 'มาทีหลัง' } }));
    const late = g.rows('contacts').find((row) => row.email === 'late@gmail.com');
    assert.equal(late.name, 'มาทีหลัง');
    assert.equal(Number(g.rows('contacts').find((row) => row.email === 'a@gmail.com').useCount), 1, 'unchanged co-hosts are not counted again');
  });

  test('admins rename and remove contacts', () => {
    const token = signIn();
    ok(bookOnline(token, { attendeeEmails: ['x@gmail.com', 'y@gmail.com'] }));
    const admin = g.loginAdmin();
    const renamed = ok(api('adminRenameContact', { sessionToken: admin, email: 'X@gmail.com', name: '  เอ็กซ์   ทดสอบ ' }));
    assert.equal(renamed.find((item) => item.email === 'x@gmail.com').name, 'เอ็กซ์ ทดสอบ');
    const removed = ok(api('adminRemoveContact', { sessionToken: admin, email: 'y@gmail.com' }));
    assert.ok(!removed.some((item) => item.email === 'y@gmail.com'));
    assert.equal(g.rows('contacts').length, 1);
    assert.match(api('adminRemoveContact', { sessionToken: admin, email: 'y@gmail.com' }).error.message, /ไม่พบอีเมล/);
    assert.equal(api('adminRemoveContact', { email: 'x@gmail.com' }).ok, false, 'admins only');
    assert.equal(g.audit('CONTACT_REMOVED').length, 1);
  });

  test('onsite bookings do not create contacts', () => {
    const token = signIn();
    ok(api('createBooking', Object.assign(g.bookingInput({ priority: 'NORMAL' }), { memberToken: token })));
    assert.equal(g.rows('contacts').length, 0);
  });
});

test.describe('booker email is required for online meetings', () => {
  test.beforeEach(() => { g.fresh(); g.meetApiOk(); });

  test('an admin booking an online meeting must give the booker email; onsite stays optional', () => {
    const admin = g.loginAdmin();
    const online = api('createBooking', Object.assign(g.bookingInput({ meetingType: 'ONLINE', roomId: 'ONLINE', priority: 'NORMAL', requesterEmail: '', attendeeEmails: ['a@gmail.com'] }), { sessionToken: admin }));
    assert.match(online.error.message, /ต้องใส่อีเมลผู้สร้างประชุม/);
    const onsite = api('createBooking', Object.assign(g.bookingInput({ priority: 'NORMAL', requesterEmail: '' }), { sessionToken: admin }));
    assert.equal(onsite.ok, true);
  });

  test('a signed-in account always has its own email as booker email', () => {
    const token = signIn();
    const booking = ok(bookOnline(token, { requesterEmail: '' }));
    assert.equal(booking.requesterEmail, 'tsmile.hr@gmail.com');
  });
});

test.describe('per-meeting recordings folder', () => {
  const OWNER = 'tsmile.it.official@gmail.com';
  const SYSTEM = 'system@example.com';

  function setup(adminOnly) {
    g.fresh();
    g.meetApiOk();
    g.mock.addDriveFolder('folder-tsmile', 'Reservation System - Google Meet Recordings', OWNER, [g.mock.state.currentUser, SYSTEM]);
    globalThis.SettingsService.set('meet_recordings_folder_id', 'folder-tsmile');
    globalThis.SettingsService.set('meet_recordings_admin_only', adminOnly ? 'true' : 'false');
    const token = signIn();
    const booking = ok(bookOnline(token, { title: 'งบ Q4', attendeeEmails: ['cohost@gmail.com', 'guest@gmail.com'] }));
    globalThis.DatabaseService.upsertByKey('bookings', 'id', booking.id, { id: booking.id, startTime: isoMinutesFromNow(-90), endTime: isoMinutesFromNow(-30) });
    return { token, booking };
  }

  function recordings(map) {
    g.mock.state.urlFetchHandler = (url) => {
      if (url.indexOf('/conferenceRecords?filter=') >= 0) return { code: 200, body: { conferenceRecords: Object.keys(map).map((name) => ({ name: name, endTime: 'x' })) } };
      const record = Object.keys(map).find((name) => url.endsWith(name + '/recordings'));
      if (record) return { code: 200, body: { recordings: map[record] } };
      return { code: 404, body: 'x' };
    };
  }
  const generated = (file) => ({ state: 'FILE_GENERATED', driveDestination: { file: file } });

  test('video and companion files go into one folder per meeting inside the department folder, shared view-only', () => {
    const { token, booking } = setup(false);
    const meeting = 'งบ Q4 - 2026/11/21 10:00 GMT+07:00';
    g.mock.addDriveFolder('meet-folder', meeting, OWNER, []);
    g.mock.addDriveFile('rec-1', meeting + ' - Recording', { folderId: 'meet-folder' });
    g.mock.addDriveFile('notes-1', meeting + ' - โน้ตโดย Gemini', { folderId: 'meet-folder' });
    recordings({ 'conferenceRecords/c1': [generated('rec-1')] });
    globalThis.MeetRecordingService.syncPendingRecordings();
    const files = g.mock.state.driveFiles;
    const folders = g.mock.state.driveFolders;
    const meetingFolderId = files['rec-1'].folderId;
    const date = globalThis.Utilities.formatDate(new Date(globalThis.DatabaseService.findByKey('bookings', 'id', booking.id).startTime), 'Asia/Bangkok', 'ddMMyyyy');
    assert.equal(folders[meetingFolderId].name, 'Meet ' + date + ' - งบ Q4');
    assert.equal(folders[folders[meetingFolderId].parent].name, 'ฝ่ายบริหารสำนักงาน');
    assert.equal(files['notes-1'].folderId, meetingFolderId, 'notes go to the same meeting folder');
    assert.deepEqual(folders[meetingFolderId].viewers.sort(), ['cohost@gmail.com', 'guest@gmail.com', 'somchai@example.com'], 'the booker email given in the form + co-hosts');
    assert.deepEqual(files['rec-1'].editors, [], 'files are not shared one by one as editors any more');
    const saved = globalThis.DatabaseService.findByKey('bookings', 'id', booking.id);
    assert.equal(saved.recordingFolderId, meetingFolderId);
    const details = JSON.parse(g.audit('MEET_RECORDING_ORGANIZED')[0].details);
    assert.equal(details.folderUrl, 'https://drive.google.com/drive/folders/' + meetingFolderId);
    // "my bookings" links to the folder
    const mine = ok(api('memberBookings', { memberToken: token }));
    assert.equal(mine.history.find((item) => item.id === booking.id).recordingFolderId, meetingFolderId);
  });

  test('a second recording of the same meeting goes into the same folder', () => {
    const { booking } = setup(false);
    g.mock.addDriveFile('rec-1', 'a.mp4', {});
    recordings({ 'conferenceRecords/c1': [generated('rec-1')] });
    globalThis.MeetRecordingService.syncPendingRecordings();
    g.mock.addDriveFile('rec-2', 'b.mp4', {});
    recordings({ 'conferenceRecords/c1': [generated('rec-1')], 'conferenceRecords/c2': [generated('rec-2')] });
    globalThis.MeetRecordingService.syncPendingRecordings();
    const files = g.mock.state.driveFiles;
    assert.equal(files['rec-2'].folderId, files['rec-1'].folderId);
    assert.equal(Object.values(g.mock.state.driveFolders).filter((folder) => /^Meet /.test(folder.name)).length, 1);
    assert.equal(globalThis.DatabaseService.findByKey('bookings', 'id', booking.id).recordingFileId, 'rec-1,rec-2');
  });

  test('a person the folder cannot be shared with is reported, the others still get it', () => {
    setup(false);
    g.mock.state.failShareFor = ['guest@gmail.com'];
    g.mock.addDriveFile('rec-1', 'a.mp4', {});
    recordings({ 'conferenceRecords/c1': [generated('rec-1')] });
    globalThis.MeetRecordingService.syncPendingRecordings();
    const details = JSON.parse(g.audit('MEET_RECORDING_ORGANIZED')[0].details);
    assert.deepEqual(details.sharedWith.sort(), ['cohost@gmail.com', 'somchai@example.com']);
    assert.match(details.shareFailed[0], /guest@gmail\.com/);
  });

  test('with "admins only" on, the meeting folder is not shared and co-hosts are removed from the files', () => {
    const { token, booking } = setup(true);
    g.mock.addDriveFile('rec-1', 'a.mp4', { editors: ['cohost@gmail.com'] });
    recordings({ 'conferenceRecords/c1': [generated('rec-1')] });
    globalThis.MeetRecordingService.syncPendingRecordings();
    const file = g.mock.state.driveFiles['rec-1'];
    assert.deepEqual(g.mock.state.driveFolders[file.folderId].viewers || [], []);
    assert.deepEqual(file.editors, []);
    const mine = ok(api('memberBookings', { memberToken: token }));
    assert.equal(mine.history.find((item) => item.id === booking.id).recordingFolderId, '', 'the folder link is hidden too');
  });
});
