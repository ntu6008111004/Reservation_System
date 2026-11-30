'use strict';

// Booking accounts: email + password sign-in for the listed accounts only, first sign-in sets the
// password, admins manage accounts and passwords, and a master key opens every booking account.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

const MASTER = 'Test-Master#9';
const ADMIN_KEY = 'Test-Admin#7';

function setup() {
  g.fresh();
  globalThis.MemberService.setMasterKey(MASTER);
  globalThis.MemberService.setAdminKey(ADMIN_KEY);
}

function api(action, data) {
  return globalThis.routeApi(action, data || {});
}

function ok(response) {
  assert.equal(response.ok, true, response.error && response.error.message ? response.error.message : JSON.stringify(response));
  return response.data;
}

function failMessage(response) {
  assert.equal(response.ok, false, 'expected an error');
  return (response.error && response.error.message) || response.message || JSON.stringify(response);
}

function accountRows() {
  return g.rows('members').filter((row) => row.role === 'USER' || row.role === 'ADMIN');
}

test('the agreed 7 accounts are created once: 5 bookers + info@ and tsmile as admins', () => {
  setup();
  ok(api('memberLogin', { email: 'acc.vamdt@gmail.com' }));
  const rows = accountRows();
  assert.equal(rows.length, 7);
  const byEmail = Object.fromEntries(rows.map((row) => [row.email, row]));
  ['tsmile.group@gmail.com', 'tsmile.hr@gmail.com', 'tsmile.official.manager@gmail.com', 'acc.vamdt@gmail.com', 'ar.vamdt@gmail.com']
    .forEach((email) => assert.equal(byEmail[email].role, 'USER', email));
  assert.equal(byEmail['info@dentcos.com'].role, 'ADMIN');
  assert.equal(byEmail['tsmile.it.official@gmail.com'].role, 'ADMIN');
  assert.equal(byEmail['tsmile.hr@gmail.com'].fullName, 'นายชวนากร สุวรรณเลิศ');
  assert.equal(byEmail['tsmile.hr@gmail.com'].position, 'ผู้จัดการฝ่ายบุคคล');
  // no password yet: each owner sets their own
  rows.forEach((row) => assert.equal(row.passwordHash, ''));
  // seeding again changes nothing, and a removed account is not re-created
  ok(api('memberLogin', { email: 'acc.vamdt@gmail.com' }));
  assert.equal(accountRows().length, 7);
  assert.equal(g.audit('MEMBER_ACCOUNTS_SEEDED').length, 1);
});

test('an email that is not on the list cannot sign in or book', () => {
  setup();
  assert.match(failMessage(api('memberLogin', { email: 'someone@gmail.com', password: 'whatever1' })), /ไม่มีสิทธิ์จองห้อง/);
  // even with the master key
  assert.match(failMessage(api('memberLogin', { email: 'someone@gmail.com', password: MASTER })), /ไม่มีสิทธิ์จองห้อง/);
  assert.match(failMessage(api('memberLogin', { email: 'not-an-email', password: 'x' })), /อีเมลให้ถูกต้อง/);
  // booking without a session is refused
  assert.match(failMessage(api('createBooking', g.bookingInput({ priority: 'NORMAL' }))), /อีเมลและรหัสผ่าน/);
});

test('old phone sign-in actions are gone', () => {
  setup();
  assert.match(failMessage(api('memberRegister', { phone: '0811111111', fullName: 'x' })), /Unknown API action/);
  // a phone number in the email box is not an account
  assert.match(failMessage(api('memberLogin', { phone: '0811111111' })), /อีเมล/);
});

test('first sign-in: no password → setPassword, then the owner chooses one and is signed in', () => {
  setup();
  const first = ok(api('memberLogin', { email: ' TSMILE.HR@gmail.com ', password: 'anything' }));
  assert.deepEqual(first, { status: 'setPassword', email: 'tsmile.hr@gmail.com', fullName: 'นายชวนากร สุวรรณเลิศ' });
  assert.match(failMessage(api('memberSetPassword', { email: 'tsmile.hr@gmail.com', newPassword: '123' })), /อย่างน้อย 6/);
  const session = ok(api('memberSetPassword', { email: 'tsmile.hr@gmail.com', newPassword: 'arm-secret', remember: true }));
  assert.equal(session.status, 'ok');
  assert.equal(session.member.email, 'tsmile.hr@gmail.com');
  assert.ok(session.token);
  // stored as a salted hash, never the password
  const row = accountRows().find((item) => item.email === 'tsmile.hr@gmail.com');
  assert.notEqual(row.passwordHash, '');
  assert.ok(!JSON.stringify(g.rows('members')).includes('arm-secret'));
  // a second "first password" is refused (nobody can take over a set account this way)
  assert.match(failMessage(api('memberSetPassword', { email: 'tsmile.hr@gmail.com', newPassword: 'hijack-123' })), /ตั้งรหัสผ่านแล้ว/);
  // next time: the password is required and must match
  assert.match(failMessage(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: '' })), /ไม่ถูกต้อง/);
  assert.match(failMessage(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'wrong-pass' })), /ไม่ถูกต้อง/);
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'arm-secret' })).status, 'ok');
  assert.ok(g.audit('MEMBER_PASSWORD_SET').length >= 1);
});

test('the master key opens every booking account, with or without a password set', () => {
  setup();
  ok(api('memberSetPassword', { email: 'ar.vamdt@gmail.com', newPassword: 'waew-pass' }));
  const withPassword = ok(api('memberLogin', { email: 'ar.vamdt@gmail.com', password: MASTER }));
  assert.equal(withPassword.status, 'ok');
  const withoutPassword = ok(api('memberLogin', { email: 'tsmile.group@gmail.com', password: MASTER }));
  assert.equal(withoutPassword.status, 'ok');
  // the account still has no password of its own afterwards: its owner sets it at their first sign-in
  assert.equal(ok(api('memberLogin', { email: 'tsmile.group@gmail.com', password: '' })).status, 'setPassword');
  const audit = g.audit('MEMBER_LOGIN').map((row) => JSON.parse(row.details).method);
  assert.ok(audit.includes('master_key'));
  // the master key is kept only as a hash in Script Properties
  const props = g.mock.state.scriptProperties;
  assert.ok(props.MEMBER_MASTER_KEY_HASH && props.MEMBER_MASTER_KEY_HASH !== MASTER);
  assert.ok(!JSON.stringify(g.rows('settings')).includes(MASTER));
});

test('without a stored master key the built-in default hash is used', () => {
  g.fresh();
  const M = globalThis.MemberService;
  assert.equal(g.mock.state.scriptProperties.MEMBER_MASTER_KEY_HASH, undefined);
  // the default only matches its own key: a random guess does not get in
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'guess-123' })).status, 'setPassword');
  assert.equal(typeof M.DEFAULT_MASTER_SALT, 'string');
});

test('the admin key opens the admin page for the admin-role accounts only; the master key never does', () => {
  setup();
  // the master key opens booking accounts only
  assert.match(failMessage(api('adminLogin', { username: 'info@dentcos.com', password: MASTER })), /Invalid admin login/);
  assert.match(failMessage(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: MASTER })), /Invalid admin login/);
  // the admin key works even before the admin set their own password, and their own password keeps working
  const viaKey = ok(api('adminLogin', { username: 'info@dentcos.com', password: ADMIN_KEY }));
  assert.equal(viaKey.username, 'info@dentcos.com');
  ok(api('adminAccounts', { sessionToken: viaKey.sessionToken }));
  ok(api('memberSetPassword', { email: 'tsmile.it.official@gmail.com', newPassword: 'it-own-pass' }));
  assert.ok(ok(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: ADMIN_KEY })).sessionToken);
  assert.ok(ok(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: 'it-own-pass' })).sessionToken);
  const methods = g.audit('ADMIN_LOGIN').map((row) => JSON.parse(row.details).method);
  assert.deepEqual(methods, ['admin_key', 'admin_key', 'password']);
  // the admin key does not open booking accounts as a password
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: ADMIN_KEY })).status, 'setPassword');
  // booker accounts and unknown emails cannot open the admin page
  assert.match(failMessage(api('adminLogin', { username: 'tsmile.hr@gmail.com', password: ADMIN_KEY })), /Invalid admin login/);
  assert.match(failMessage(api('adminLogin', { username: 'someone@gmail.com', password: ADMIN_KEY })), /Invalid admin login/);
  // a disabled admin account cannot
  const id = accountRows().find((row) => row.email === 'info@dentcos.com').id;
  ok(api('adminSaveAccount', { sessionToken: viaKey.sessionToken, account: { id, email: 'info@dentcos.com', fullName: 'ผู้ดูแลระบบ (info)', role: 'ADMIN', active: false } }));
  assert.match(failMessage(api('adminLogin', { username: 'info@dentcos.com', password: ADMIN_KEY })), /Invalid admin login/);
});

test('admins change the admin key; the old one stops working at once', () => {
  setup();
  const token = ok(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: ADMIN_KEY })).sessionToken;
  assert.match(failMessage(api('adminSetAdminKey', { sessionToken: token, adminKey: '123' })), /อย่างน้อย 6/);
  assert.match(failMessage(api('adminSetAdminKey', { adminKey: 'abcdefg' })), /Admin session/);
  ok(api('adminSetAdminKey', { sessionToken: token, adminKey: 'New-Admin-88' }));
  assert.match(failMessage(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: ADMIN_KEY })), /Invalid admin login/);
  assert.ok(ok(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: 'New-Admin-88' })).sessionToken);
  assert.equal(g.audit('ADMIN_KEY_CHANGED').length, 1);
  assert.ok(!JSON.stringify(g.rows('audit_logs')).includes('New-Admin-88'));
  assert.ok(!JSON.stringify(g.rows('settings')).includes('New-Admin-88'));
});

test('five wrong admin-page passwords lock that admin email for a while', () => {
  setup();
  for (let i = 0; i < 5; i++) assert.match(failMessage(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: 'bad-' + i })), /Invalid admin login/);
  assert.match(failMessage(api('adminLogin', { username: 'tsmile.it.official@gmail.com', password: ADMIN_KEY })), /หลายครั้ง/);
});

test('admin-role accounts open the admin page with their own password; bookers cannot', () => {
  setup();
  ok(api('memberSetPassword', { email: 'tsmile.it.official@gmail.com', newPassword: 'it-admin-pass' }));
  const admin = ok(api('adminLogin', { username: 'TSMILE.IT.OFFICIAL@gmail.com', password: 'it-admin-pass' }));
  assert.equal(admin.username, 'tsmile.it.official@gmail.com');
  assert.ok(admin.sessionToken);
  ok(api('adminDashboard', { sessionToken: admin.sessionToken }));
  ok(api('memberSetPassword', { email: 'tsmile.hr@gmail.com', newPassword: 'arm-secret' }));
  assert.match(failMessage(api('adminLogin', { username: 'tsmile.hr@gmail.com', password: 'arm-secret' })), /Invalid admin login/);
  // the existing admins sheet login keeps working
  const sheetAdmin = g.loginAdmin();
  ok(api('adminAccounts', { sessionToken: sheetAdmin }));
});

test('five wrong passwords lock that email for a while', () => {
  setup();
  ok(api('memberSetPassword', { email: 'acc.vamdt@gmail.com', newPassword: 'ae-pass-1' }));
  for (let i = 0; i < 5; i++) failMessage(api('memberLogin', { email: 'acc.vamdt@gmail.com', password: 'bad-' + i }));
  assert.match(failMessage(api('memberLogin', { email: 'acc.vamdt@gmail.com', password: 'ae-pass-1' })), /หลายครั้ง/);
  // an admin password reset unlocks it
  const token = g.loginAdmin();
  const id = accountRows().find((row) => row.email === 'acc.vamdt@gmail.com').id;
  ok(api('adminSetAccountPassword', { sessionToken: token, memberId: id, password: 'ae-new-pass' }));
  assert.equal(ok(api('memberLogin', { email: 'acc.vamdt@gmail.com', password: 'ae-new-pass' })).status, 'ok');
});

test('admins list, add, edit and disable accounts; hashes never leave the server', () => {
  setup();
  const token = g.loginAdmin();
  assert.match(failMessage(api('adminAccounts', {})), /Admin session/);
  const list = ok(api('adminAccounts', { sessionToken: token }));
  assert.equal(list.length, 7);
  assert.ok(list.every((item) => item.passwordHash === undefined && item.salt === undefined));
  assert.ok(list.every((item) => item.hasPassword === false && item.active === true));

  const added = ok(api('adminSaveAccount', { sessionToken: token, account: { email: 'New.Person@Gmail.com', fullName: 'คนใหม่ ทดสอบ', position: 'หัวหน้า', role: 'USER' } }));
  assert.equal(added.email, 'new.person@gmail.com');
  assert.equal(ok(api('memberLogin', { email: 'new.person@gmail.com' })).status, 'setPassword');
  assert.match(failMessage(api('adminSaveAccount', { sessionToken: token, account: { email: 'tsmile.hr@gmail.com', fullName: 'ซ้ำ' } })), /มีบัญชีอยู่แล้ว/);
  assert.match(failMessage(api('adminSaveAccount', { sessionToken: token, account: { email: 'x@gmail.com', fullName: '' } })), /ชื่อ-นามสกุล/);

  // edit keeps the password and id
  ok(api('memberSetPassword', { email: 'new.person@gmail.com', newPassword: 'np-pass-1' }));
  const edited = ok(api('adminSaveAccount', { sessionToken: token, account: { id: added.id, email: 'new.person@gmail.com', fullName: 'คนใหม่ แก้ชื่อ', role: 'USER', active: true } }));
  assert.equal(edited.id, added.id);
  assert.equal(edited.fullName, 'คนใหม่ แก้ชื่อ');
  assert.equal(edited.hasPassword, true);

  // disable: signed out and cannot sign in
  const session = ok(api('memberLogin', { email: 'new.person@gmail.com', password: 'np-pass-1' }));
  ok(api('adminSaveAccount', { sessionToken: token, account: { id: added.id, email: 'new.person@gmail.com', fullName: 'คนใหม่ แก้ชื่อ', active: false } }));
  assert.match(failMessage(api('memberVerify', { memberToken: session.token })), /เข้าสู่ระบบ/);
  assert.match(failMessage(api('memberLogin', { email: 'new.person@gmail.com', password: 'np-pass-1' })), /ปิดใช้งาน/);
  assert.match(failMessage(api('memberLogin', { email: 'new.person@gmail.com', password: MASTER })), /ปิดใช้งาน/);
  assert.ok(g.audit('MEMBER_ACCOUNT_CREATED').length === 1 && g.audit('MEMBER_ACCOUNT_UPDATED').length === 2);
});

test('admins set or clear any account password; old sessions end', () => {
  setup();
  const token = g.loginAdmin();
  const before = ok(api('memberLogin', { email: 'tsmile.official.manager@gmail.com', password: MASTER }));
  const id = accountRows().find((row) => row.email === 'tsmile.official.manager@gmail.com').id;
  assert.match(failMessage(api('adminSetAccountPassword', { sessionToken: token, memberId: id, password: '12' })), /อย่างน้อย 6/);
  const set = ok(api('adminSetAccountPassword', { sessionToken: token, memberId: id, password: 'boss-pass-1' }));
  assert.equal(set.hasPassword, true);
  assert.match(failMessage(api('memberVerify', { memberToken: before.token })), /เข้าสู่ระบบ/);
  assert.equal(ok(api('memberLogin', { email: 'tsmile.official.manager@gmail.com', password: 'boss-pass-1' })).status, 'ok');
  const cleared = ok(api('adminSetAccountPassword', { sessionToken: token, memberId: id, password: '' }));
  assert.equal(cleared.hasPassword, false);
  assert.equal(ok(api('memberLogin', { email: 'tsmile.official.manager@gmail.com', password: 'boss-pass-1' })).status, 'setPassword');
  assert.match(failMessage(api('adminSetAccountPassword', { sessionToken: token, memberId: 'nope', password: 'abcdef' })), /ไม่พบบัญชี/);
  assert.match(failMessage(api('adminSetAccountPassword', { memberId: id, password: 'abcdef' })), /Admin session/);
});

test('admins change the master key; the old one stops working at once', () => {
  setup();
  const token = g.loginAdmin();
  assert.match(failMessage(api('adminSetMasterKey', { sessionToken: token, masterKey: '123' })), /อย่างน้อย 6/);
  assert.match(failMessage(api('adminSetMasterKey', { masterKey: 'abcdefg' })), /Admin session/);
  ok(api('adminSetMasterKey', { sessionToken: token, masterKey: 'New-Master-77' }));
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER })).status, 'setPassword');
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'New-Master-77' })).status, 'ok');
  assert.equal(g.audit('MEMBER_MASTER_KEY_CHANGED').length, 1);
  assert.ok(!JSON.stringify(g.rows('audit_logs')).includes('New-Master-77'));
});

test('members change their own password', () => {
  setup();
  const session = ok(api('memberSetPassword', { email: 'tsmile.hr@gmail.com', newPassword: 'arm-secret' }));
  assert.match(failMessage(api('memberChangePassword', { memberToken: session.token, currentPassword: 'bad', newPassword: 'arm-next-1' })), /ไม่ถูกต้อง/);
  ok(api('memberChangePassword', { memberToken: session.token, currentPassword: 'arm-secret', newPassword: 'arm-next-1' }));
  assert.match(failMessage(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'arm-secret' })), /ไม่ถูกต้อง/);
  assert.equal(ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'arm-next-1' })).status, 'ok');
});

test('an older phone-registered row with the same email is upgraded and keeps its bookings', () => {
  g.fresh();
  globalThis.DatabaseService.appendObject('members', { id: 'MBR-OLD', phone: '065-820-8088', phoneKey: '658208088', fullName: 'อาร์ม เดิม', email: 'tsmile.hr@gmail.com', source: 'self-register', active: 'true' });
  globalThis.DatabaseService.appendObject('member_sessions', { sessionId: 's1', memberId: 'MBR-OLD', tokenHash: globalThis.Utils.sha256('oldtoken'), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), active: 'true' });
  globalThis.MemberService.setMasterKey(MASTER);
  const session = ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }));
  assert.equal(session.member.id, 'MBR-OLD');
  assert.equal(accountRows().length, 7);
  // a phone-only row without the account role cannot use its old session
  globalThis.DatabaseService.appendObject('members', { id: 'MBR-PHONE', phone: '081-111-1111', fullName: 'คนเก่า', active: 'true' });
  globalThis.DatabaseService.appendObject('member_sessions', { sessionId: 's2', memberId: 'MBR-PHONE', tokenHash: globalThis.Utils.sha256('phonetoken'), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), active: 'true' });
  assert.match(failMessage(api('memberVerify', { memberToken: 'phonetoken' })), /เข้าสู่ระบบ/);
});

test('a signed-in account books as itself, with its email; the priority is required', () => {
  setup();
  g.meetApiOk();
  const session = ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }));
  const input = g.bookingInput({ requesterName: 'ใครก็ได้', requesterEmail: '' });
  assert.match(failMessage(api('createBooking', Object.assign({}, input, { memberToken: session.token }))), /ระดับความสำคัญ/);
  assert.match(failMessage(api('createBooking', Object.assign({}, input, { priority: 'SUPER', memberToken: session.token }))), /ระดับความสำคัญ/);
  const booking = ok(api('createBooking', Object.assign({}, input, { priority: 'high', memberToken: session.token })));
  assert.equal(booking.priority, 'HIGH');
  assert.equal(booking.requesterName, 'นายชวนากร สุวรรณเลิศ (อาร์ม)');
  assert.equal(booking.requesterEmail, 'tsmile.hr@gmail.com');
  assert.equal(booking.requesterPhone, '065-820-8088');
  assert.equal(booking.createdBy, 'นายชวนากร สุวรรณเลิศ (tsmile.hr@gmail.com)');
  assert.equal(g.rows('bookings')[0].priority, 'HIGH');
  const mine = ok(api('memberBookings', { memberToken: session.token }));
  assert.equal(mine.upcoming[0].priority, 'HIGH');
  assert.equal(JSON.parse(g.audit('BOOKING_CREATED')[0].details).priority, 'HIGH');
});

test('every priority level is accepted and an online meeting shows it in the calendar description', () => {
  setup();
  g.meetApiOk();
  const session = ok(api('memberLogin', { email: 'tsmile.hr@gmail.com', password: MASTER }));
  ['URGENT', 'NORMAL', 'LOW'].forEach((priority, index) => {
    const booking = ok(api('createBooking', Object.assign(g.bookingInput({ priority, startTime: g.future(2 + index, 10), endTime: g.future(2 + index, 11) }), { memberToken: session.token })));
    assert.equal(booking.priority, priority);
  });
  const online = ok(api('createBooking', Object.assign(g.bookingInput({ priority: 'URGENT', meetingType: 'ONLINE', roomId: 'ONLINE', attendeeEmails: ['cohost@gmail.com'] }), { memberToken: session.token })));
  assert.equal(online.priority, 'URGENT');
  const inserted = g.mock.state.calls.filter((call) => call.name === 'Calendar.Events.insert').pop();
  assert.ok(inserted, 'calendar event created');
  assert.match(JSON.stringify(inserted.args), /ระดับความสำคัญ: ด่วนมาก \/ เรื่องฉุกเฉิน \(Urgent\)/);
});

test('the members sheet keeps its old columns in place and appends the new ones', () => {
  setup();
  const headers = globalThis.DatabaseService.SHEETS.members;
  assert.deepEqual(headers.slice(0, 14), ['id', 'phone', 'phoneKey', 'fullName', 'nickName', 'department', 'email', 'source', 'assetStaffId', 'active', 'createdAt', 'updatedAt', 'lastLoginAt', 'lastDepartment']);
  assert.deepEqual(headers.slice(14), ['role', 'position', 'passwordHash', 'salt', 'passwordUpdatedAt']);
  const bookingHeaders = globalThis.DatabaseService.SHEETS.bookings;
  assert.equal(bookingHeaders[bookingHeaders.indexOf('department') + 1], 'priority');
  // new columns are only ever appended (30 Nov 2026: summaryOptOut after recordingFolderId)
  assert.deepEqual(bookingHeaders.slice(-2), ['recordingFolderId', 'summaryOptOut']);
});
