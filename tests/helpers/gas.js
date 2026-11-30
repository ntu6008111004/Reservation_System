/**
 * โหลดไฟล์ .gs ทั้งหมดเข้า global scope เดียวกันเหมือน Apps Script จริง
 * (ใช้ vm.runInThisContext + file URL จึงวัด coverage ของไฟล์ .gs ได้ตรงบรรทัด)
 */

'use strict';

process.env.TZ = 'Asia/Bangkok';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const mock = require('./gas-mock');

const ROOT = path.join(__dirname, '..', '..');
const GS_FILES = fs.readdirSync(ROOT).filter((file) => file.endsWith('.js')).sort();
const SPREADSHEET_ID = 'sheet-test-db';
const ASSET_SPREADSHEET_ID = 'asset-sheet';
const ASSET_STAFF_HEADERS = ['ID', 'FullName', 'NickName', 'Department', 'Phone', 'Email', 'LocationID', 'Note', 'IsDemo', 'CreatedAt', 'UpdatedAt', 'SourceKey', 'AltPhone', 'IsApprover', 'LicenseNo', 'LicenseExpiry'];
const ASSET_ACCOUNT_HEADERS = ['ID', 'OwnerType', 'OwnerID', 'AccountType', 'AccountName', 'Secret', 'LinkedPhone', 'Note', 'IsDemo', 'CreatedAt', 'UpdatedAt', 'SourceKey'];

/** ชีตระบบทรัพย์สิน (Tsmile ASSET) จำลอง — Sheets เก็บเบอร์เป็นตัวเลขจนเลข 0 หายเหมือนจริง */
function assetSheet(staffRows, accountRows) {
  const ss = new mock.FakeSpreadsheet(ASSET_SPREADSHEET_ID, 'Tsmile ASSET');
  [['AssetStaff', ASSET_STAFF_HEADERS, staffRows], ['AssetAccounts', ASSET_ACCOUNT_HEADERS, accountRows]].forEach(([name, headers, rowsIn]) => {
    const sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    (rowsIn || []).forEach((row, index) => {
      sheet.getRange(index + 2, 1, 1, headers.length).setValues([headers.map((header) => (row[header] === undefined ? '' : row[header]))]);
    });
  });
  mock.state.spreadsheets[ASSET_SPREADSHEET_ID] = ss;
  mock.state.scriptProperties.ASSET_SPREADSHEET_ID = ASSET_SPREADSHEET_ID;
  return ss;
}

mock.install(globalThis);

function loadGasFiles() {
  GS_FILES.forEach((file) => {
    const full = path.join(ROOT, file);
    vm.runInThisContext(fs.readFileSync(full, 'utf8'), { filename: pathToFileURL(full).href });
  });
}

/**
 * เริ่มสภาพใหม่ทุกเทสต์: ล้างบริการจำลอง โหลดโค้ดใหม่ และ (ค่าเริ่มต้น) สร้างฐานข้อมูลด้วย setupDatabase()
 * options.setup=false  → ไม่สร้างฐานข้อมูล (ใช้ทดสอบการติดตั้งครั้งแรก)
 */
function fresh(options) {
  const config = Object.assign({ setup: true }, options || {});
  mock.reset();
  if (config.currentUser) mock.state.currentUser = config.currentUser;
  // Like production after activateSystemAccount(): the web app runs as the activated system account.
  // options.activated=false → the state before the move (Calendar creates the Meet rooms).
  if (config.activated !== false) mock.state.scriptProperties.SYSTEM_ACCOUNT_EMAIL = mock.state.currentUser;
  mock.state.spreadsheets[SPREADSHEET_ID] = new mock.FakeSpreadsheet(SPREADSHEET_ID, 'Reservation System DB');
  if (config.spreadsheetId !== false) mock.state.scriptProperties.SPREADSHEET_ID = SPREADSHEET_ID;
  assetSheet(config.assetStaff || [], config.assetAccounts || []);
  loadGasFiles();
  if (config.setup) globalThis.setupDatabase();
  mock.state.calls = [];
  return mock.state;
}

function sheet(name) {
  return mock.state.spreadsheets[SPREADSHEET_ID].getSheetByName(name);
}

function rows(name) {
  const target = sheet(name);
  return target ? target.objects() : [];
}

function audit(action) {
  return rows('audit_logs').filter((row) => !action || row.action === action);
}

/** สร้างผู้ดูแลและล็อกอิน คืน sessionToken */
function loginAdmin(username, password) {
  const user = username || 'admin@example.com';
  const pass = password || 'Secret#1234';
  globalThis.AdminAuthService.createAdmin(user, pass);
  return globalThis.AdminAuthService.login(user, pass).sessionToken;
}

/** วัน-เวลาในอนาคต (ตามเวลาไทย) คืน ISO string */
function future(daysAhead, hour, minute) {
  const date = new Date();
  date.setDate(date.getDate() + (daysAhead === undefined ? 1 : daysAhead));
  date.setHours(hour === undefined ? 10 : hour, minute || 0, 0, 0);
  return date.toISOString();
}

function bookingInput(overrides) {
  return Object.assign({
    meetingType: 'ONSITE',
    roomId: 'ROOM-101',
    title: 'ประชุมทีม',
    requesterName: 'สมชาย ใจดี',
    requesterEmail: 'somchai@example.com',
    // 'บริหารสำนักงาน' is a department admins start with, so it is valid even without asset staff.
    department: 'บริหารสำนักงาน',
    startTime: future(1, 10),
    endTime: future(1, 11),
    notes: ''
  }, overrides || {});
}

const MEET_API = 'https://meet.googleapis.com/v2/';
const CALENDAR_ROOM_CONFIG = { accessType: 'OPEN', artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } };

/**
 * Google Meet REST API จำลองแบบสำเร็จทุกขั้น เก็บห้องและสมาชิก (ผู้ร่วมจัด) ไว้ใน state ที่คืนกลับ
 *   options.createFails = 'ข้อความ'  → สร้างห้องผ่าน Meet API ไม่ได้ (เช่น Gmail ส่วนตัว) ระบบต้องถอยไปใช้ห้องจาก Calendar
 *   options.handler(url, params)    → ตอบเองก่อนสำหรับกรณีพิเศษ
 */
function meetApiOk(extra) {
  const options = extra || {};
  const meet = { spaces: {}, seq: 0, memberSeq: 0 };
  mock.state.meet = meet;
  const find = (key) => Object.values(meet.spaces).find((entry) => entry.space.name === key || entry.space.name === 'spaces/' + key || entry.space.meetingCode === key);
  mock.state.urlFetchHandler = (url, params) => {
    if (options.handler) {
      const custom = options.handler(url, params);
      if (custom) return custom;
    }
    const method = String(params.method || 'get').toLowerCase();
    const path = url.indexOf(MEET_API) === 0 ? url.slice(MEET_API.length) : url;
    const body = params.payload ? JSON.parse(params.payload) : {};
    let match;
    if (path === 'spaces' && method === 'post') {
      if (options.createFails) return { code: 403, body: options.createFails };
      meet.seq += 1;
      const code = 'apx-' + String(1000 + meet.seq).slice(-4).replace(/\d/g, (d) => 'abcdefghij'[d]) + '-mtg';
      const space = { name: 'spaces/sp' + meet.seq, meetingCode: code, meetingUri: 'https://meet.google.com/' + code, config: body.config || {} };
      meet.spaces[space.name] = { space: space, members: [] };
      return { code: 200, body: space };
    }
    if ((match = path.match(/^(spaces\/[^/?]+)\/members(\?.*)?$/))) {
      const entry = meet.spaces[match[1]];
      if (!entry) return { code: 404, body: 'space not found' };
      if (method === 'get') return { code: 200, body: { members: entry.members.slice() } };
      if (entry.members.some((member) => member.email === body.email)) return { code: 409, body: 'ALREADY_EXISTS' };
      meet.memberSeq += 1;
      const member = { name: match[1] + '/members/m' + meet.memberSeq, email: body.email, role: body.role || 'ROLE_UNSPECIFIED' };
      entry.members.push(member);
      return { code: 200, body: member };
    }
    if ((match = path.match(/^(spaces\/[^/?]+)\/members\/([^/?]+)$/)) && method === 'delete') {
      const entry = meet.spaces[match[1]];
      const index = entry ? entry.members.findIndex((member) => member.name === path) : -1;
      if (index === -1) return { code: 404, body: 'member not found' };
      entry.members.splice(index, 1);
      return { code: 200, body: {} };
    }
    if ((match = path.match(/^(spaces\/[^/?]+)\?updateMask=/)) && method === 'patch') {
      const entry = meet.spaces[match[1]];
      if (entry) {
        Object.assign(entry.space.config, body.config);
        return { code: 200, body: entry.space };
      }
      return { code: 200, body: { name: body.name, config: CALENDAR_ROOM_CONFIG } };
    }
    if ((match = path.match(/^spaces\/([^/?:]+)$/)) && method === 'get') {
      const entry = find(match[1]);
      if (entry) return { code: 200, body: entry.space };
      return { code: 200, body: { name: 'spaces/space-' + match[1], meetingCode: match[1], config: CALENDAR_ROOM_CONFIG } };
    }
    return { code: 404, body: { error: 'not mocked: ' + url } };
  };
  return meet;
}

/** สมาชิกของห้อง Meet ที่ระบบสร้าง (อีเมล → บทบาท) */
function meetMembers(spaceName) {
  const entry = mock.state.meet && mock.state.meet.spaces[spaceName];
  const out = {};
  (entry ? entry.members : []).forEach((member) => { out[member.email] = member.role; });
  return out;
}

module.exports = {
  mock,
  ROOT,
  GS_FILES,
  SPREADSHEET_ID,
  ASSET_SPREADSHEET_ID,
  ASSET_STAFF_HEADERS,
  assetSheet,
  fresh,
  loadGasFiles,
  sheet,
  rows,
  audit,
  loginAdmin,
  future,
  bookingInput,
  meetApiOk,
  meetMembers
};
