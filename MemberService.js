// Booking accounts: only the accounts listed here (seeded once, then managed by admins) can book.
// Sign-in is email + password. A new account sets its own password at its first sign-in; admins can
// set or clear any account's password, and the master key (hash only, Script Properties) opens every
// booking account — never the admin page, which has its own admin key for admin-role accounts.
var MemberService = (function () {
  var REMEMBER_DAYS = 30;
  var SESSION_HOURS = 12;
  var MIN_PASSWORD_LENGTH = 6;
  var MAX_FAILED_LOGINS = 5;
  var LOCK_MINUTES = 10;
  var LOGIN_REQUIRED = 'กรุณาเข้าสู่ระบบด้วยอีเมลและรหัสผ่านอีกครั้ง';
  var NOT_ALLOWED = 'อีเมลนี้ไม่มีสิทธิ์จองห้อง กรุณาติดต่อผู้ดูแลระบบ';
  var WRONG_PASSWORD = 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
  var ROLES = ['USER', 'ADMIN'];
  var SEED_VERSION = '1';
  var SEED_PROPERTY = 'MEMBER_ACCOUNTS_SEEDED';
  var MASTER_HASH_PROPERTY = 'MEMBER_MASTER_KEY_HASH';
  var MASTER_SALT_PROPERTY = 'MEMBER_MASTER_KEY_SALT';
  // The owner's chosen starting master key, kept as a salted hash only; admins replace it in the admin page.
  var DEFAULT_MASTER_SALT = 'tsmile-booking-master-v1';
  var DEFAULT_MASTER_HASH = '6b3b32dda231ed0fac93cfa86898e763605f0edcdd4460adc962e2bbefec6c44';
  // The admin page has its own shared key (owner's choice), separate from the master key.
  var ADMIN_KEY_HASH_PROPERTY = 'ADMIN_PAGE_KEY_HASH';
  var ADMIN_KEY_SALT_PROPERTY = 'ADMIN_PAGE_KEY_SALT';
  var DEFAULT_ADMIN_KEY_SALT = 'tsmile-admin-key-v1';
  var DEFAULT_ADMIN_KEY_HASH = '361ea5c37234e97a498c5c81d8fdcf51af37274a02c7180cf2ffe121a3fa8517';
  var SEED_ACCOUNTS = [
    { email: 'tsmile.group@gmail.com', fullName: 'นางสัจจพร ดวงโภชน์', nickName: 'คุณพี่อ้อ', position: 'ผู้อำนวยการฝ่ายบริหารสำนักงาน', phone: '081-716-3833', role: 'USER' },
    { email: 'tsmile.hr@gmail.com', fullName: 'นายชวนากร สุวรรณเลิศ', nickName: 'อาร์ม', position: 'ผู้จัดการฝ่ายบุคคล', phone: '065-820-8088', role: 'USER' },
    { email: 'tsmile.official.manager@gmail.com', fullName: 'นายพรชัย นันทะปารียอง', nickName: 'บอส', position: 'ผู้จัดการฝ่ายเน็ทเวิร์ค มาร์เก็ตติ้ง', phone: '085-038-5081', role: 'USER' },
    { email: 'acc.vamdt@gmail.com', fullName: 'นางสาวณัฐนันท์ อินทรีย์', nickName: 'เอ๋', position: 'หัวหน้าบัญชีค่าใช้จ่าย/เจ้าหนี้', phone: '080-493-9998', role: 'USER' },
    { email: 'ar.vamdt@gmail.com', fullName: 'นางสาวภาสินี วรรณภิระ', nickName: 'แวว', position: 'หัวหน้าบัญชีรายได้/ลูกหนี้', phone: '097-924-0638', role: 'USER' },
    { email: 'info@dentcos.com', fullName: 'ผู้ดูแลระบบ (info)', nickName: '', position: 'ผู้ดูแลระบบ', phone: '', role: 'ADMIN' },
    { email: 'tsmile.it.official@gmail.com', fullName: 'ผู้ดูแลระบบ (IT)', nickName: '', position: 'ผู้ดูแลระบบ', phone: '', role: 'ADMIN' }
  ];

  // Still used by AssetDirectory to match phone numbers.
  function phoneKey(value) {
    var digits = String(value === null || value === undefined ? '' : value).replace(/\D/g, '');
    if (digits.length > 9) digits = digits.replace(/^66/, '');
    return digits.replace(/^0+/, '');
  }

  function clean(value, maxLength) {
    return String(value === undefined || value === null ? '' : value).trim().slice(0, maxLength);
  }

  function normalizeEmail(value) {
    return clean(value, 254).toLowerCase();
  }

  function requireEmail(value) {
    var email = normalizeEmail(value);
    if (!email || !ValidationService.isEmail(email)) throw new Error('กรุณากรอกอีเมลให้ถูกต้อง');
    return email;
  }

  function requireNewPassword(password) {
    var text = String(password === undefined || password === null ? '' : password);
    if (text.length < MIN_PASSWORD_LENGTH) throw new Error('รหัสผ่านต้องยาวอย่างน้อย ' + MIN_PASSWORD_LENGTH + ' ตัวอักษร');
    if (text.length > 100) throw new Error('รหัสผ่านยาวเกินไป');
    return text;
  }

  function hashPassword(password, salt) {
    return Utils.sha256(String(password) + ':' + String(salt));
  }

  function isAccount(member) {
    return !!member && ROLES.indexOf(String(member.role)) !== -1;
  }

  function hasPassword(member) {
    return !!(member && member.passwordHash && member.salt);
  }

  function publicProfile(member) {
    return {
      id: member.id,
      email: member.email || '',
      fullName: member.fullName,
      nickName: member.nickName || '',
      position: member.position || '',
      department: member.department || '',
      lastDepartment: member.lastDepartment || '',
      phone: member.phone || '',
      role: member.role || ''
    };
  }

  // What the admin page shows: never the hash or salt.
  function adminView(member) {
    var view = publicProfile(member);
    view.active = String(member.active) !== 'false';
    view.hasPassword = hasPassword(member);
    view.passwordUpdatedAt = member.passwordUpdatedAt || '';
    view.lastLoginAt = member.lastLoginAt || '';
    return view;
  }

  // The department a staff member last booked for becomes the default of their next booking.
  function rememberDepartment(memberId, department) {
    var member = memberId && DatabaseService.findByKey('members', 'id', memberId);
    if (!member || !department || member.lastDepartment === department) return false;
    DatabaseService.upsertByKey('members', 'id', member.id, { id: member.id, lastDepartment: department, updatedAt: Utils.nowIso() });
    return true;
  }

  function actorLabel(member) {
    return member.fullName + ' (' + (member.email || member.phone || member.id) + ')';
  }

  function withLock(fn) {
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      return fn();
    } finally {
      lock.releaseLock();
    }
  }

  function accounts() {
    return DatabaseService.listObjects('members').filter(isAccount);
  }

  function findAccountByEmail(email) {
    return accounts().filter(function (item) { return normalizeEmail(item.email) === email; })[0] || null;
  }

  // Creates the agreed accounts once. An earlier phone-registered row with the same email is upgraded,
  // so its booking history stays linked. Accounts admins remove later are not re-created.
  function ensureSeeded() {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(SEED_PROPERTY) === SEED_VERSION) return false;
    var rows = DatabaseService.listObjects('members');
    var now = Utils.nowIso();
    SEED_ACCOUNTS.forEach(function (seed) {
      var existing = rows.filter(function (item) { return normalizeEmail(item.email) === seed.email; })[0];
      if (existing && isAccount(existing)) return;
      var member = existing ? { id: existing.id } : { id: 'MBR-' + Utils.uuid(), createdAt: now, source: 'account', active: 'true' };
      member.email = seed.email;
      member.fullName = seed.fullName;
      member.nickName = seed.nickName;
      member.position = seed.position;
      member.phone = seed.phone;
      member.role = seed.role;
      member.active = 'true';
      member.updatedAt = now;
      DatabaseService.upsertByKey('members', 'id', member.id, member);
    });
    props.setProperty(SEED_PROPERTY, SEED_VERSION);
    AuditLogService.log('SYSTEM', 'MEMBER_ACCOUNTS_SEEDED', 'member', 'seed', { emails: SEED_ACCOUNTS.map(function (seed) { return seed.email; }) });
    return true;
  }

  // A shared key kept as a salted hash in Script Properties, with a built-in default until admins set one.
  function storedKeyMatches(password, key) {
    if (!password) return false;
    var props = PropertiesService.getScriptProperties();
    var hash = props.getProperty(key.hashProperty);
    var salt = props.getProperty(key.saltProperty);
    if (!hash || !salt) {
      hash = key.defaultHash;
      salt = key.defaultSalt;
    }
    return hashPassword(password, salt) === hash;
  }

  function storeKey(value, key) {
    var text = requireNewPassword(value);
    var salt = Utils.uuid();
    var props = PropertiesService.getScriptProperties();
    props.setProperty(key.saltProperty, salt);
    props.setProperty(key.hashProperty, hashPassword(text, salt));
    return { changed: true, updatedAt: Utils.nowIso() };
  }

  var MASTER_KEY = { hashProperty: MASTER_HASH_PROPERTY, saltProperty: MASTER_SALT_PROPERTY, defaultHash: DEFAULT_MASTER_HASH, defaultSalt: DEFAULT_MASTER_SALT };
  var ADMIN_KEY = { hashProperty: ADMIN_KEY_HASH_PROPERTY, saltProperty: ADMIN_KEY_SALT_PROPERTY, defaultHash: DEFAULT_ADMIN_KEY_HASH, defaultSalt: DEFAULT_ADMIN_KEY_SALT };

  function masterKeyMatches(password) {
    return storedKeyMatches(password, MASTER_KEY);
  }

  function setMasterKey(masterKey) {
    return storeKey(masterKey, MASTER_KEY);
  }

  function adminKeyMatches(password) {
    return storedKeyMatches(password, ADMIN_KEY);
  }

  function setAdminKey(adminKey) {
    return storeKey(adminKey, ADMIN_KEY);
  }

  // A few wrong passwords lock that email for a while (slows down guessing).
  function failureKey(email) {
    return 'member-login-fail:' + Utils.sha256(email);
  }

  function assertNotLocked(email) {
    var record = CacheLayer.get(failureKey(email));
    if (record && record.count >= MAX_FAILED_LOGINS) {
      throw new Error('ใส่รหัสผิดหลายครั้ง กรุณารอ ' + LOCK_MINUTES + ' นาทีแล้วลองใหม่ หรือติดต่อผู้ดูแลระบบ');
    }
  }

  function recordFailure(email) {
    var record = CacheLayer.get(failureKey(email)) || { count: 0 };
    record.count += 1;
    CacheLayer.put(failureKey(email), record, LOCK_MINUTES * 60);
  }

  function startSession(member, remember, auditAction, details) {
    var token = Utils.uuid().replace(/-/g, '') + Utils.uuid().replace(/-/g, '');
    var now = new Date();
    var lifetime = remember === false ? SESSION_HOURS * 3600000 : REMEMBER_DAYS * 86400000;
    var expires = new Date(now.getTime() + lifetime);
    DatabaseService.appendObject('member_sessions', {
      sessionId: Utils.uuid(),
      memberId: member.id,
      tokenHash: Utils.sha256(token),
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      active: 'true'
    });
    DatabaseService.upsertByKey('members', 'id', member.id, { id: member.id, lastLoginAt: now.toISOString() });
    AuditLogService.log(actorLabel(member), auditAction, 'member', member.id, details || {});
    return { status: 'ok', token: token, expiresAt: expires.toISOString(), member: publicProfile(member) };
  }

  function activeAccount(email) {
    var member = findAccountByEmail(email);
    if (!member) throw new Error(NOT_ALLOWED);
    if (String(member.active) === 'false') throw new Error('บัญชีนี้ถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
    return member;
  }

  // An account without a password yet answers 'setPassword' so its owner can choose one.
  function login(emailInput, password, remember) {
    var email = requireEmail(emailInput);
    ensureSeeded();
    assertNotLocked(email);
    var member = activeAccount(email);
    var text = String(password === undefined || password === null ? '' : password);
    if (masterKeyMatches(text)) return startSession(member, remember, 'MEMBER_LOGIN', { method: 'master_key' });
    if (!hasPassword(member)) return { status: 'setPassword', email: email, fullName: member.fullName };
    if (!text || hashPassword(text, member.salt) !== member.passwordHash) {
      recordFailure(email);
      throw new Error(WRONG_PASSWORD);
    }
    CacheLayer.remove(failureKey(email));
    return startSession(member, remember, 'MEMBER_LOGIN', { method: 'password' });
  }

  function storePassword(member, password) {
    var salt = Utils.uuid();
    var now = Utils.nowIso();
    DatabaseService.upsertByKey('members', 'id', member.id, {
      id: member.id,
      passwordHash: hashPassword(password, salt),
      salt: salt,
      passwordUpdatedAt: now,
      updatedAt: now
    });
  }

  // Only while the account has no password: the first sign-in chooses it.
  function setFirstPassword(emailInput, newPassword, remember) {
    var email = requireEmail(emailInput);
    var password = requireNewPassword(newPassword);
    ensureSeeded();
    return withLock(function () {
      var member = activeAccount(email);
      if (hasPassword(member)) throw new Error('บัญชีนี้ตั้งรหัสผ่านแล้ว กรุณาเข้าสู่ระบบด้วยรหัสผ่าน (ลืมรหัสให้ติดต่อผู้ดูแลระบบ)');
      storePassword(member, password);
      return startSession(member, remember, 'MEMBER_PASSWORD_SET', { by: 'self_first_login' });
    });
  }

  function changePassword(token, currentPassword, newPassword) {
    var member = requireSession(token);
    var password = requireNewPassword(newPassword);
    var current = String(currentPassword === undefined || currentPassword === null ? '' : currentPassword);
    var ok = !hasPassword(member) || hashPassword(current, member.salt) === member.passwordHash || masterKeyMatches(current);
    if (!ok) throw new Error('รหัสผ่านปัจจุบันไม่ถูกต้อง');
    storePassword(member, password);
    AuditLogService.log(actorLabel(member), 'MEMBER_PASSWORD_CHANGED', 'member', member.id, { by: 'self' });
    return { changed: true };
  }

  // Speed: every page load and booking checks the session; the sessions sheet only grows (30-day
  // sign-ins are never deleted), so a found session is remembered for a few minutes by its token
  // hash. Sign-out, password reset and disabling an account drop the remembered copy at once, and
  // the expiry and the account's active flag are still checked on every request.
  var SESSION_CACHE_SECONDS = 600;

  function sessionCacheKey(tokenHash) {
    return 'member-session:' + tokenHash;
  }

  function findSession(token) {
    if (!token) return null;
    var tokenHash = Utils.sha256(token);
    var now = new Date();
    var cached = CacheLayer.get(sessionCacheKey(tokenHash));
    if (cached && String(cached.active) === 'true' && new Date(cached.expiresAt) > now) return cached;
    var session = DatabaseService.listObjects('member_sessions').filter(function (item) {
      return item.tokenHash === tokenHash && String(item.active) === 'true' && new Date(item.expiresAt) > now;
    })[0] || null;
    if (session) CacheLayer.put(sessionCacheKey(tokenHash), session, SESSION_CACHE_SECONDS);
    return session;
  }

  function forgetSession(tokenHash) {
    CacheLayer.remove(sessionCacheKey(tokenHash));
  }

  // Sessions of rows that are not booking accounts (old phone sign-ins) no longer count.
  function requireSession(token) {
    var session = findSession(token);
    var member = session ? DatabaseService.findByKey('members', 'id', session.memberId) : null;
    if (!isAccount(member) || String(member.active) === 'false') throw new Error(LOGIN_REQUIRED);
    return member;
  }

  function logout(token) {
    var session = findSession(token);
    if (!session) return { loggedOut: false };
    session.active = 'false';
    DatabaseService.upsertByKey('member_sessions', 'tokenHash', session.tokenHash, session);
    forgetSession(session.tokenHash);
    return { loggedOut: true };
  }

  // Ends every session of an account (after a password reset or when it is disabled).
  function endSessions(memberId) {
    DatabaseService.listObjects('member_sessions')
      .filter(function (item) { return String(item.memberId) === String(memberId) && String(item.active) === 'true'; })
      .forEach(function (item) {
        item.active = 'false';
        DatabaseService.upsertByKey('member_sessions', 'tokenHash', item.tokenHash, item);
        forgetSession(item.tokenHash);
      });
  }

  // ----- admin page -----

  function listAccounts() {
    ensureSeeded();
    return accounts()
      .sort(function (a, b) { return String(a.role).localeCompare(String(b.role)) || String(a.fullName).localeCompare(String(b.fullName), 'th'); })
      .map(adminView);
  }

  function saveAccount(input, actor) {
    input = input || {};
    var email = requireEmail(input.email);
    var fullName = clean(input.fullName, 150);
    if (!fullName) throw new Error('กรุณากรอกชื่อ-นามสกุล');
    var role = ROLES.indexOf(String(input.role)) !== -1 ? String(input.role) : 'USER';
    ensureSeeded();
    return withLock(function () {
      var rows = DatabaseService.listObjects('members');
      var existing = input.id ? rows.filter(function (item) { return String(item.id) === String(input.id) && isAccount(item); })[0] : null;
      if (input.id && !existing) throw new Error('ไม่พบบัญชีนี้');
      var sameEmail = accounts().filter(function (item) { return normalizeEmail(item.email) === email && (!existing || item.id !== existing.id); })[0];
      if (sameEmail) throw new Error('อีเมลนี้มีบัญชีอยู่แล้ว');
      var now = Utils.nowIso();
      var oldRow = !existing ? rows.filter(function (item) { return normalizeEmail(item.email) === email; })[0] : null;
      var member = existing || oldRow || { id: 'MBR-' + Utils.uuid(), createdAt: now, source: 'account' };
      var active = input.active === false || String(input.active) === 'false' ? 'false' : 'true';
      var record = {
        id: member.id,
        email: email,
        fullName: fullName,
        nickName: clean(input.nickName, 80),
        position: clean(input.position, 120),
        phone: clean(input.phone, 30),
        role: role,
        active: active,
        updatedAt: now
      };
      if (!existing && !oldRow) {
        record.createdAt = now;
        record.source = 'account';
      }
      DatabaseService.upsertByKey('members', 'id', member.id, record);
      if (active === 'false') endSessions(member.id);
      AuditLogService.log(actor, existing ? 'MEMBER_ACCOUNT_UPDATED' : 'MEMBER_ACCOUNT_CREATED', 'member', member.id, { email: email, role: role, active: active });
      return adminView(DatabaseService.findByKey('members', 'id', member.id));
    });
  }

  // An empty password clears it: the owner chooses a new one at their next sign-in.
  function adminSetPassword(memberId, password, actor) {
    var member = DatabaseService.findByKey('members', 'id', memberId);
    if (!isAccount(member)) throw new Error('ไม่พบบัญชีนี้');
    var text = String(password === undefined || password === null ? '' : password);
    if (text) {
      storePassword(member, requireNewPassword(text));
    } else {
      DatabaseService.upsertByKey('members', 'id', member.id, { id: member.id, passwordHash: '', salt: '', passwordUpdatedAt: Utils.nowIso(), updatedAt: Utils.nowIso() });
    }
    endSessions(member.id);
    CacheLayer.remove(failureKey(normalizeEmail(member.email)));
    AuditLogService.log(actor, text ? 'MEMBER_PASSWORD_SET' : 'MEMBER_PASSWORD_CLEARED', 'member', member.id, { email: member.email, by: 'admin' });
    return adminView(DatabaseService.findByKey('members', 'id', member.id));
  }

  // Admin-role accounts may also open the admin page with their own password or the admin key
  // (never the master key). Booker accounts never can. Wrong passwords count toward the same lock.
  function verifyAdminAccount(emailInput, password) {
    var email = normalizeEmail(emailInput);
    if (!email) return null;
    ensureSeeded();
    var member = findAccountByEmail(email);
    if (!member || member.role !== 'ADMIN' || String(member.active) === 'false') return null;
    assertNotLocked(email);
    var text = String(password === undefined || password === null ? '' : password);
    var method = adminKeyMatches(text) ? 'admin_key'
      : hasPassword(member) && hashPassword(text, member.salt) === member.passwordHash ? 'password' : '';
    if (!method) {
      recordFailure(email);
      return null;
    }
    CacheLayer.remove(failureKey(email));
    return { member: member, method: method };
  }

  return {
    phoneKey: phoneKey,
    publicProfile: publicProfile,
    rememberDepartment: rememberDepartment,
    actorLabel: actorLabel,
    login: login,
    setFirstPassword: setFirstPassword,
    changePassword: changePassword,
    requireSession: requireSession,
    logout: logout,
    ensureSeeded: ensureSeeded,
    listAccounts: listAccounts,
    saveAccount: saveAccount,
    adminSetPassword: adminSetPassword,
    setMasterKey: setMasterKey,
    setAdminKey: setAdminKey,
    verifyAdminAccount: verifyAdminAccount,
    SEED_ACCOUNTS: SEED_ACCOUNTS,
    hashPassword: hashPassword,
    DEFAULT_MASTER_SALT: DEFAULT_MASTER_SALT
  };
})();
