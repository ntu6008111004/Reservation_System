'use strict';

// The page uses the starting data sent with the HTML (no extra "bootstrap" round trip), checks the
// saved sign-in at the same time, and still works the old way when the data is missing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp } = require('../helpers/ui');

test('with the starting data in the page, no bootstrap request is made and rooms/departments show', async () => {
  const app = await openApp({ preload: () => JSON.parse(globalThis.initialBootstrapJson_()) });
  assert.ok(!app.actions().includes('bootstrap'), JSON.stringify(app.actions()));
  assert.ok(app.$$('#departmentSelect option').length > 1);
  assert.equal(app.text('#status'), 'พร้อมใช้งาน');
  // booking still works end to end
  await app.loginMember();
  await app.fillBooking();
  await app.submitBooking();
  assert.ok(app.actions().includes('createBooking'));
  assert.equal(globalThis.DatabaseService.listObjects('bookings').length, 1);
  app.close();
});

test('without the starting data (or a failed build = null) the page asks for it as before', async () => {
  for (const preload of [undefined, null]) {
    const app = await openApp(preload === undefined ? {} : { preload });
    assert.ok(app.actions().includes('bootstrap'));
    assert.equal(app.text('#status'), 'พร้อมใช้งาน');
    app.close();
  }
});

test('a remembered sign-in is checked together with the page start and the booking form opens', async () => {
  const first = await openApp();
  await first.loginMember();
  const saved = first.window.localStorage.getItem('member_session');
  first.close();
  const app = await openApp({ fresh: false, storage: { member_session: saved }, preload: () => JSON.parse(globalThis.initialBootstrapJson_()) });
  // no bootstrap request (it came with the page); after the sign-in check the saved contacts load
  assert.deepEqual(app.actions(), ['memberVerify', 'contacts']);
  assert.ok(app.visible('#bookingLayout'));
  assert.equal(app.$('#requesterEmail').value, 'tsmile.hr@gmail.com');
  app.close();
});

test('a remembered admin sign-in loads the admin panels in the background', async () => {
  const first = await openApp();
  await first.loginAdmin();
  const saved = first.window.localStorage.getItem('admin_session');
  first.close();
  const app = await openApp({ fresh: false, storage: { admin_session: saved } });
  assert.ok(app.actions().includes('adminVerifySession'));
  assert.ok(app.actions().includes('adminAccounts'));
  // admin panels are unlocked (they sit in the admin tab) and the accounts list is filled
  assert.equal(app.$('#adminAccountsPanel').hidden, false);
  assert.equal(app.$$('#adminAccountsTableBody tr').length, 7);
  app.close();
});
