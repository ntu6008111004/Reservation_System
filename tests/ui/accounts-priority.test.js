'use strict';

// The real page (Index + Styles + Client) against the real server code: email/password sign-in,
// first-password setup, the required priority, the new wording and the admin account tools.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, g, TEST_MASTER_KEY } = require('../helpers/ui');

test('the booking page asks for email + password; the phone sign-in and registration are gone', async () => {
  const app = await openApp();
  assert.ok(app.visible('#memberGate'));
  assert.ok(app.visible('#memberEmailInput'));
  assert.ok(app.visible('#memberPasswordInput'));
  assert.equal(app.$('#memberPhoneInput'), null);
  assert.equal(app.$('#memberRegisterStep'), null);
  assert.ok(!app.visible('#bookingLayout'));
  assert.ok(!/เบอร์มือถือ/.test(app.document.body.textContent));
  app.close();
});

test('a listed account signs in for the first time by setting its own password', async () => {
  const app = await openApp();
  await app.loginMember('ar.vamdt@gmail.com', '');
  assert.ok(app.visible('#memberSetPasswordStep'));
  assert.ok(!app.visible('#memberLoginStep'));
  assert.equal(app.text('#memberSetPasswordName'), 'นางสาวภาสินี วรรณภิระ');
  // mismatch is caught on the page
  await app.type('#memberFirstPassword', 'waew-pass');
  await app.type('#memberFirstPasswordConfirm', 'waew-pazz');
  await app.click('#memberSetPasswordButton');
  assert.match(app.result().message, /ไม่ตรงกัน/);
  assert.ok(!app.actions().includes('memberSetPassword'));
  await app.closeResult();
  await app.type('#memberFirstPasswordConfirm', 'waew-pass');
  await app.click('#memberSetPasswordButton');
  assert.ok(app.actions().includes('memberSetPassword'));
  assert.ok(app.visible('#bookingLayout'));
  assert.equal(app.text('#memberBarName'), 'นางสาวภาสินี วรรณภิระ (แวว)');
  assert.equal(app.text('#memberBarEmail'), 'ar.vamdt@gmail.com');
  assert.equal(app.$('#requesterName').value, 'นางสาวภาสินี วรรณภิระ (แวว)');
  assert.equal(app.$('#requesterEmail').value, 'ar.vamdt@gmail.com');
  // the password never stays in the page's storage
  assert.ok(!JSON.stringify(Object.assign({}, app.window.localStorage)).includes('waew-pass'));
  app.close();
});

test('an email that is not on the list is refused with a clear message', async () => {
  const app = await openApp();
  await app.loginMember('stranger@gmail.com', 'abcdef');
  assert.equal(app.result().title, 'เข้าสู่ระบบไม่สำเร็จ');
  assert.match(app.result().message, /ไม่มีสิทธิ์จองห้อง/);
  assert.ok(!app.visible('#bookingLayout'));
  app.close();
});

test('the priority must be chosen (no default) and is saved with the booking', async () => {
  const app = await openApp();
  await app.loginMember();
  assert.ok(app.visible('#bookingLayout'));
  const radios = app.$$('input[name="priority"]');
  assert.deepEqual(radios.map((radio) => radio.value), ['URGENT', 'HIGH', 'NORMAL', 'LOW']);
  assert.ok(radios.every((radio) => !radio.checked));
  assert.match(app.text('.priority-toggle'), /มีปัญหาใหญ่เกิดขึ้น ต้องคุยและแก้ปัญหาเดี๋ยวนี้/);
  assert.match(app.text('.priority-toggle'), /ประชุมแชร์ไอเดีย คุยแลกเปลี่ยนความรู้/);
  // the priority sits right after the room select
  const fields = app.$$('#bookingForm .field, #bookingForm .priority-toggle');
  const roomIndex = fields.findIndex((el) => el.querySelector && el.querySelector('#roomSelect'));
  assert.ok(fields[roomIndex + 1].querySelector('#priorityLabel'));

  await app.fillBooking({ priority: '' });
  await app.submitBooking();
  assert.match(app.result().message, /ระดับความสำคัญ/);
  assert.ok(!app.actions().includes('createBooking'));
  await app.closeResult();

  await app.choose('input[name="priority"][value="URGENT"]');
  await app.submitBooking();
  assert.ok(app.actions().includes('createBooking'));
  assert.equal(g.rows('bookings')[0].priority, 'URGENT');
  // the form is cleared without a default priority for the next booking
  assert.ok(app.$$('input[name="priority"]').every((radio) => !radio.checked));
  // shown in "my bookings"
  await app.click('.tab-button[data-tab="mine"]');
  assert.match(app.text('#myUpcomingList'), /ด่วนมาก/);
  app.close();
});

test('the co-host tip says "บันทึกวิดีโออัตโนมัติ" and nothing says "อัดวิดีโอ" anymore', async () => {
  const app = await openApp();
  const html = app.document.documentElement.outerHTML;
  assert.match(html, /ระบบบันทึกวิดีโออัตโนมัติ/);
  assert.ok(!/อัดวิดีโอ/.test(html));
  app.close();
});

test('members change their password from the bar', async () => {
  const app = await openApp();
  await app.loginMember();
  await app.click('#memberChangePasswordButton');
  assert.ok(app.visible('#memberPasswordPanel'));
  await app.type('#memberCurrentPassword', TEST_MASTER_KEY);
  await app.type('#memberNewPasswordInput', 'arm-new-1');
  await app.type('#memberNewPasswordConfirm', 'arm-new-1');
  await app.click('#memberPasswordSaveButton');
  assert.ok(!app.visible('#memberPasswordPanel'));
  assert.equal(globalThis.routeApi('memberLogin', { email: 'tsmile.hr@gmail.com', password: 'arm-new-1' }).data.status, 'ok');
  // signing out hides the panel and shows the sign-in again
  await app.click('#memberLogoutButton');
  assert.ok(app.visible('#memberGate'));
  assert.ok(!app.visible('#memberPasswordPanel'));
  app.close();
});

test('admins see the accounts, add one, set and clear a password, and change the master key', async () => {
  const app = await openApp();
  await app.loginAdmin();
  assert.ok(app.visible('#adminAccountsPanel'));
  assert.ok(app.$('.admin-subnav a[href="#adminAccountsPanel"]'), 'admin menu links to the accounts section');
  // every menu link scrolls inside the page instead of following the link (which <base target="_top"> breaks)
  const scrolled = [];
  app.window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.id); };
  app.$$('.admin-subnav a[href^="#"]').forEach((link) => {
    const click = new app.window.MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true, link.getAttribute('href'));
  });
  assert.ok(scrolled.includes('adminAccountsPanel') && scrolled.includes('adminDashboardPanel'), JSON.stringify(scrolled));
  delete app.window.HTMLElement.prototype.scrollIntoView;
  const rows = app.$$('#adminAccountsTableBody tr');
  assert.equal(rows.length, 7);
  assert.match(app.text('#adminAccountsTableBody'), /tsmile\.hr@gmail\.com/);
  assert.match(app.text('#adminAccountsTableBody'), /ยังไม่ตั้ง/);
  assert.ok(!app.document.documentElement.outerHTML.includes('passwordHash'));

  // add
  await app.type('#accountEmailInput', 'new.boss@gmail.com');
  await app.type('#accountFullNameInput', 'คนใหม่ ทดลอง');
  await app.type('#accountPositionInput', 'ผู้จัดการ');
  await app.click('#accountSaveButton');
  assert.equal(app.$$('#adminAccountsTableBody tr').length, 8);
  assert.ok(app.visible('#accountPasswordField'));

  // set a password for it
  await app.type('#accountPasswordInput', 'boss-pass-9');
  await app.click('#accountPasswordSaveButton');
  assert.equal(globalThis.routeApi('memberLogin', { email: 'new.boss@gmail.com', password: 'boss-pass-9' }).data.status, 'ok');
  assert.match(app.text('#adminAccountsState'), /ตั้งรหัสผ่านใหม่ให้ new\.boss@gmail\.com/);

  // clear it again
  await app.click('#accountPasswordClearButton');
  assert.equal(globalThis.routeApi('memberLogin', { email: 'new.boss@gmail.com', password: 'boss-pass-9' }).data.status, 'setPassword');

  // edit an existing one from the table
  const editButton = app.$$('.admin-edit-account').find((button) => {
    const row = button.closest('tr');
    return row && /tsmile\.hr@gmail\.com/.test(row.textContent);
  });
  await app.click(editButton);
  assert.equal(app.$('#accountEmailInput').value, 'tsmile.hr@gmail.com');
  app.$('#accountActiveToggle').checked = false;
  await app.click('#accountSaveButton');
  assert.match(app.text('#adminAccountsTableBody'), /ปิดใช้งาน/);

  // admin key
  await app.type('#adminKeyInput', 'Brand-New-Admin1');
  await app.click('#adminKeySaveButton');
  assert.equal(app.$('#adminKeyInput').value, '');
  assert.ok(globalThis.routeApi('adminLogin', { username: 'info@dentcos.com', password: 'Brand-New-Admin1' }).ok);

  // master key
  await app.type('#masterKeyInput', 'Brand-New-Key1');
  await app.click('#masterKeySaveButton');
  assert.equal(app.$('#masterKeyInput').value, '');
  assert.equal(globalThis.routeApi('memberLogin', { email: 'ar.vamdt@gmail.com', password: 'Brand-New-Key1' }).data.status, 'ok');
  assert.ok(app.logs.every(([level]) => level !== 'jsdomError'), JSON.stringify(app.logs));
  app.close();
});
