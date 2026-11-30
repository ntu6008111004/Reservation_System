'use strict';

// Owner's change of 2026-10-09: "ผู้บริหาร" → "บริหารสำนักงาน" (list, bookings, members) and two
// accounting departments added, done once on the live system; "/" allowed in department names
// with "-" in the recordings folder name.

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../helpers/gas');

// The live system before the change: extras = ["ผู้บริหาร"], a booking and a member using it.
function liveBefore() {
  g.fresh({ assetStaff: [{ ID: 'S1', FullName: 'ก', Department: 'บัญชี', Phone: '081-111-1111' }, { ID: 'S2', FullName: 'ข', Department: 'IT', Phone: '082-222-2222' }] });
  delete g.mock.state.scriptProperties.DEPARTMENTS_MIGRATED_20261009;
  const D = globalThis.DatabaseService;
  globalThis.SettingsService.set('extra_departments', '["ผู้บริหาร"]');
  D.appendObject('bookings', { id: 'B-OLD', status: 'CONFIRMED', title: 'เก่า', department: 'ผู้บริหาร' });
  D.appendObject('bookings', { id: 'B-IT', status: 'CONFIRMED', title: 'ไอที', department: 'IT' });
  D.appendObject('members', { id: 'M-OLD', email: 'x@x.com', department: 'ผู้บริหาร', lastDepartment: 'ผู้บริหาร' });
  globalThis.CacheLayer.remove('departments:list');
  g.loadGasFiles();
}

test('the live list changes once: ผู้บริหาร is renamed and the two accounting departments are added', () => {
  liveBefore();
  const names = globalThis.routeApi('bootstrap', {}).data.settings.departments.map((item) => item.name);
  assert.ok(!names.includes('ผู้บริหาร'));
  ['บริหารสำนักงาน', 'บัญชีค่าใช้จ่าย/เจ้าหนี้', 'บัญชีรายได้/ลูกหนี้', 'บัญชี', 'IT'].forEach((name) => assert.ok(names.includes(name), name));
  const labels = globalThis.DepartmentService.list().map((item) => item.label);
  assert.ok(labels.includes('ฝ่ายบริหารสำนักงาน'));
  assert.ok(labels.includes('ฝ่ายบัญชีค่าใช้จ่าย/เจ้าหนี้'));
  // existing records follow the new name; others are untouched
  const bookings = g.rows('bookings');
  assert.equal(bookings.find((row) => row.id === 'B-OLD').department, 'บริหารสำนักงาน');
  assert.equal(bookings.find((row) => row.id === 'B-IT').department, 'IT');
  assert.equal(bookings.find((row) => row.id === 'B-OLD').title, 'เก่า');
  const member = g.rows('members').find((row) => row.id === 'M-OLD');
  assert.equal(member.department, 'บริหารสำนักงาน');
  assert.equal(member.lastDepartment, 'บริหารสำนักงาน');
  const log = g.audit('DEPARTMENTS_MIGRATED');
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0].details).bookingsRenamed, 1);
});

test('starting data cached before the deploy does not hide the change', () => {
  liveBefore();
  // the old version cached the page's starting data with the old list
  globalThis.CacheLayer.put('bootstrap:v1', { settings: { departments: [{ name: 'ผู้บริหาร', label: 'ฝ่ายผู้บริหาร' }] }, rooms: [] }, 600);
  globalThis.CacheLayer.put('departments:list', ['บัญชี', 'IT', 'ผู้บริหาร'], 21600);
  const names = globalThis.routeApi('bootstrap', {}).data.settings.departments.map((item) => item.name);
  assert.ok(!names.includes('ผู้บริหาร'), JSON.stringify(names));
  assert.ok(names.includes('บริหารสำนักงาน') && names.includes('บัญชีค่าใช้จ่าย/เจ้าหนี้'));
  assert.ok(JSON.parse(globalThis.initialBootstrapJson_()).data.settings.departments.some((item) => item.name === 'บัญชีรายได้/ลูกหนี้'));
});

test('the change runs only once: a department an admin removes later is not brought back', () => {
  liveBefore();
  globalThis.DepartmentService.list();
  const token = g.loginAdmin();
  const removed = globalThis.routeApi('adminRemoveDepartment', { sessionToken: token, name: 'บัญชีรายได้/ลูกหนี้' });
  assert.equal(removed.ok, true);
  g.loadGasFiles();
  globalThis.CacheLayer.remove('departments:list');
  const names = globalThis.DepartmentService.list().map((item) => item.name);
  assert.ok(!names.includes('บัญชีรายได้/ลูกหนี้'));
  assert.equal(g.audit('DEPARTMENTS_MIGRATED').length, 1);
});

test('a new booking can use the new departments, and the old name is refused', () => {
  liveBefore();
  g.meetApiOk();
  globalThis.MemberService.setMasterKey('Test-Master#9');
  const session = globalThis.routeApi('memberLogin', { email: 'acc.vamdt@gmail.com', password: 'Test-Master#9' }).data;
  const book = (department, day) => globalThis.routeApi('createBooking', Object.assign(g.bookingInput({ department, priority: 'NORMAL', startTime: g.future(day, 10), endTime: g.future(day, 11) }), { memberToken: session.token }));
  assert.equal(book('บัญชีค่าใช้จ่าย/เจ้าหนี้', 2).data.department, 'บัญชีค่าใช้จ่าย/เจ้าหนี้');
  assert.equal(book('บริหารสำนักงาน', 3).data.department, 'บริหารสำนักงาน');
  assert.match(book('ผู้บริหาร', 4).error.message, /เลือกฝ่าย/);
});

test('admins may add names with "/" (other unsafe characters still refused); folders use "-"', () => {
  g.fresh();
  const token = g.loginAdmin();
  assert.equal(globalThis.routeApi('adminAddDepartment', { sessionToken: token, name: 'บัญชี/การเงิน' }).ok, true);
  assert.match(globalThis.routeApi('adminAddDepartment', { sessionToken: token, name: 'ผิด:ชื่อ' }).error.message, /ห้ามมีเครื่องหมาย/);
  const D = globalThis.DepartmentService;
  assert.equal(D.folderName('บัญชีค่าใช้จ่าย/เจ้าหนี้'), 'ฝ่ายบัญชีค่าใช้จ่าย-เจ้าหนี้');
  assert.equal(D.folderName('IT'), 'ฝ่าย IT');
  assert.equal(D.folderName(''), 'ไม่ระบุฝ่าย');
});

test('a new database starts with the three departments', () => {
  g.fresh();
  const names = globalThis.DepartmentService.extras();
  assert.deepEqual(names, ['บริหารสำนักงาน', 'บัญชีค่าใช้จ่าย/เจ้าหนี้', 'บัญชีรายได้/ลูกหนี้']);
});
