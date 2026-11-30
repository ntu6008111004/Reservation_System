/**
 * เปิดหน้าเว็บจริง (Index + Styles + Client) ใน jsdom แล้วต่อ google.script.run เข้ากับโค้ด .gs จริง
 * ที่รันอยู่บน Google services จำลอง จึงทดสอบได้ครบวงจร: คลิกหน้าเว็บ → api() → ชีต/Calendar จำลอง
 * สคริปต์หน้าเว็บรันด้วย filename = Client.html (แทนแท็ก <script> ด้วยช่องว่างยาวเท่ากัน) จึงวัด coverage ตรงบรรทัด
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { JSDOM, VirtualConsole } = require('jsdom');
const g = require('./gas');

const INDEX_FILE = path.join(g.ROOT, 'Index.html');
const STYLES_FILE = path.join(g.ROOT, 'Styles.html');
const CLIENT_FILE = path.join(g.ROOT, 'Client.html');

function clientSource() {
  return fs.readFileSync(CLIENT_FILE, 'utf8')
    .replace('<script>', ' '.repeat('<script>'.length))
    .replace('</script>', ' '.repeat('</script>'.length));
}

function pageHtml() {
  return fs.readFileSync(INDEX_FILE, 'utf8')
    .replace("<?!= include('Styles'); ?>", fs.readFileSync(STYLES_FILE, 'utf8'))
    .replace("<?!= include('Client'); ?>", '');
}

/** พนักงานตัวอย่างในระบบทรัพย์สิน (ใช้ล็อกอินด้วยเบอร์ในเทสต์หน้าเว็บ) */
// Tests replace the production master key with this one (the real one never appears in tests).
const TEST_MASTER_KEY = 'Test-Master#9';

const DEFAULT_STAFF = [
  { ID: 'STF-A', FullName: 'สมชาย ใจดี', NickName: 'ชาย', Department: 'IT', Phone: '081-111-1111', Email: 'somchai@example.com' },
  { ID: 'STF-B', FullName: 'สมหญิง รักงาน', Department: 'บัญชี', Phone: '082-222-2222', Email: 'somying@example.com' }
];

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 0));
}

/**
 * options.fresh=false   ใช้ฐานข้อมูลเดิม (ค่าเริ่มต้นสร้างใหม่ด้วย g.fresh())
 * options.storage       ค่าเริ่มต้นใน localStorage เช่น { admin_session: '...' }
 * options.confirm       ผลของ window.confirm (ค่าเริ่มต้น true)
 */
async function openApp(options) {
  const config = Object.assign({ fresh: true, confirm: true }, options || {});
  if (config.fresh) {
    g.fresh({ assetStaff: config.assetStaff || DEFAULT_STAFF });
    globalThis.MemberService.setMasterKey(TEST_MASTER_KEY);
  }

  const logs = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => logs.push(['jsdomError', error.message]));
  ['error', 'warn', 'log'].forEach((level) => virtualConsole.on(level, (...args) => logs.push([level, args.join(' ')])));

  const dom = new JSDOM(pageHtml(), {
    url: 'https://script.google.com/macros/s/test-deployment/exec',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: virtualConsole
  });
  const { window } = dom;
  const calls = [];
  // config.overrides: server answers forced before the page loads (e.g. for checks made on start-up).
  const overrides = Object.assign({}, config.overrides || {});
  let pending = 0;

  window.confirm = () => (typeof config.confirm === 'function' ? config.confirm() : config.confirm);
  window.scrollTo = () => {};
  Object.entries(config.storage || {}).forEach(([key, value]) => window.localStorage.setItem(key, value));

  function runner(handlers) {
    return {
      withSuccessHandler(fn) { return runner(Object.assign({}, handlers, { ok: fn })); },
      withFailureHandler(fn) { return runner(Object.assign({}, handlers, { fail: fn })); },
      api(action, data) {
        const payload = JSON.parse(JSON.stringify(data === undefined ? {} : data));
        calls.push({ action: action, data: payload });
        pending += 1;
        setTimeout(() => {
          pending -= 1;
          try {
            const override = overrides[action];
            if (override && override.fail) throw new Error(override.fail);
            const response = override && override.response ? override.response : globalThis.api(action, payload);
            if (handlers.ok) handlers.ok(JSON.parse(JSON.stringify(response)));
          } catch (error) {
            if (handlers.fail) handlers.fail(error);
          }
        }, 0);
      }
    };
  }
  // config.preload: the starting data the server puts into the page (window.__BOOTSTRAP)
  if (config.preload !== undefined) window.__BOOTSTRAP = typeof config.preload === 'function' ? config.preload() : config.preload;
  window.google = { script: {} };
  Object.defineProperty(window.google.script, 'run', { get: () => runner({}) });

  vm.runInContext(clientSource(), dom.getInternalVMContext(), { filename: pathToFileURL(CLIENT_FILE).href });

  const document = window.document;
  const app = {
    dom,
    window,
    document,
    calls,
    logs,
    $: (selector) => document.querySelector(selector),
    $$: (selector) => Array.from(document.querySelectorAll(selector)),
    /** รอจนคำขอไป server ทั้งหมดตอบกลับและ UI อัปเดตเสร็จ */
    async settle() {
      for (let i = 0; i < 200; i++) {
        await tick(0);
        if (pending === 0) {
          await tick(0);
          if (pending === 0) return;
        }
      }
      throw new Error('UI did not settle');
    },
    /** บังคับผลของ action (ทดสอบกรณี error จาก server/เครือข่าย) */
    override(action, value) { overrides[action] = value; },
    clearOverride(action) { delete overrides[action]; },
    element(target) {
      const element = typeof target === 'string' ? document.querySelector(target) : target;
      if (!element) throw new Error('Element not found: ' + target);
      return element;
    },
    async click(target) {
      app.element(target).click();
      await app.settle();
    },
    async type(target, value) {
      const element = app.element(target);
      element.value = value;
      element.dispatchEvent(new window.Event('input', { bubbles: true }));
      element.dispatchEvent(new window.Event('change', { bubbles: true }));
      await app.settle();
    },
    async press(target, key) {
      app.element(target).dispatchEvent(new window.KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true }));
      await app.settle();
    },
    async choose(target) {
      const element = app.element(target);
      element.checked = true;
      element.dispatchEvent(new window.Event('change', { bubbles: true }));
      await app.settle();
    },
    text(target) {
      return app.element(target).textContent.replace(/\s+/g, ' ').trim();
    },
    /**
     * มองเห็นจริงตาม CSS ที่คำนวณแล้ว เช่น แท็บที่ไม่ active ถูกซ่อนด้วย display:none
     * ส่วน hidden นับว่าซ่อนเสมอ เพราะ Styles.html มี [hidden] { display: none !important }
     * (jsdom ไม่รองรับ !important จึงต้องเช็ก hidden เอง — tools/qa-check.js บังคับให้กฎนี้อยู่เสมอ)
     */
    visible(target) {
      let element = app.element(target);
      while (element && element.nodeType === 1) {
        if (element.hidden || window.getComputedStyle(element).display === 'none') return false;
        element = element.parentElement;
      }
      return true;
    },
    actions() {
      return calls.map((call) => call.action);
    },
    /** กรอกฟอร์มจองด้วยวันที่ในอนาคต (วัน+1 เวลา 10:00-11:00 ถ้าไม่ระบุ) */
    async fillBooking(values) {
      const v = Object.assign({ priority: 'NORMAL', meetingType: 'ONSITE', title: 'ประชุมทีม', requesterName: 'สมชาย ใจดี', requesterEmail: 'somchai@example.com', start: '10:00', end: '11:00', daysAhead: 1 }, values || {});
      await app.choose(`input[name="meetingType"][value="${v.meetingType}"]`);
      if (v.roomId) await app.type('#roomSelect', v.roomId);
      if (v.priority) await app.choose(`input[name="priority"][value="${v.priority}"]`);
      await app.type('#title', v.title);
      if (!app.$('#requesterName').readOnly) await app.type('#requesterName', v.requesterName);
      await app.type('#requesterEmail', v.requesterEmail);
      const date = new Date();
      date.setDate(date.getDate() + v.daysAhead);
      const ymd = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      await app.type('#startDate', ymd);
      await app.type('#endDate', ymd);
      await app.type('#startClock', v.start);
      await app.type('#endClock', v.end);
      if (v.gpsUrl !== undefined) await app.type('#gpsUrl', v.gpsUrl);
      if (v.notes !== undefined) await app.type('#notes', v.notes);
      if (v.department !== undefined) await app.type('#departmentSelect', v.department);
      else if (!app.$('#departmentSelect').value) await app.type('#departmentSelect', 'บริหารสำนักงาน');
    },
    async submitBooking() {
      await app.click('#submitButton');
    },
    result() {
      return { visible: !app.$('#resultModal').hidden, title: app.text('#resultTitle'), message: app.$('#resultMessage').textContent };
    },
    async closeResult() {
      if (!app.$('#resultModal').hidden) await app.click('#resultCloseButton');
    },
    /** ล็อกอินบัญชีจองห้องด้วยอีเมล + รหัสผ่านผ่านหน้าเว็บ (ค่าเริ่มต้น = บัญชี HR ที่ระบบสร้างไว้ + มาสเตอร์คีย์ของเทสต์ TEST_MASTER_KEY) */
    async loginMember(email, password, remember) {
      await app.click('.tab-button[data-tab="booking"]');
      if (remember === false) app.$('#memberRememberToggle').checked = false;
      await app.type('#memberEmailInput', email || 'tsmile.hr@gmail.com');
      await app.type('#memberPasswordInput', password === undefined ? TEST_MASTER_KEY : password);
      await app.click('#memberLoginButton');
    },
    /** ล็อกอินผู้ดูแลผ่านหน้าเว็บ (สร้างบัญชีให้ก่อนถ้ายังไม่มี) */
    async loginAdmin(username, password) {
      const user = username || 'admin@example.com';
      const pass = password || 'Secret#1234';
      if (!globalThis.DatabaseService.findByKey('admins', 'username', user)) globalThis.AdminAuthService.createAdmin(user, pass);
      await app.click('.tab-button[data-tab="admin"]');
      await app.type('#adminUsername', user);
      await app.type('#adminPassword', pass);
      await app.click('#adminLoginButton');
    },
    close() {
      window.close();
    }
  };

  await app.settle();
  return app;
}

module.exports = { openApp, tick, g, DEFAULT_STAFF, TEST_MASTER_KEY };
