// Departments a booking belongs to: the staff departments of the asset system (read live and
// cached for 6 hours for speed, so new ones appear within 6 hours) followed by the ones admins add
// for groups the asset system does not have, such as the executives. Meeting recordings are filed
// into one folder per department.
var DepartmentService = (function () {
  var CACHE_KEY = 'departments:list';
  var CACHE_SECONDS = 21600; // 6 hours (the CacheService maximum); admin changes refresh it at once
  var EXTRA_KEY = 'extra_departments';
  var DEFAULT_EXTRAS = '["บริหารสำนักงาน","บัญชีค่าใช้จ่าย/เจ้าหนี้","บัญชีรายได้/ลูกหนี้"]';
  var UNASSIGNED_FOLDER = 'ไม่ระบุฝ่าย';
  var MAX_LENGTH = 60;
  // One-time change asked by the owner (2026-10-09): "ผู้บริหาร" becomes "บริหารสำนักงาน" (bookings and
  // members too) and the two accounting departments are added.
  var MIGRATION_PROPERTY = 'DEPARTMENTS_MIGRATED_20261009';
  var RENAMES = { 'ผู้บริหาร': 'บริหารสำนักงาน' };
  var ADD_ONCE = ['บริหารสำนักงาน', 'บัญชีค่าใช้จ่าย/เจ้าหนี้', 'บัญชีรายได้/ลูกหนี้'];

  function clean(name) {
    return String(name === undefined || name === null ? '' : name).replace(/\s+/g, ' ').trim();
  }

  function unique(names) {
    var seen = {};
    return names.filter(function (name) {
      var key = name.toLowerCase();
      if (!name || seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function extras() {
    try {
      var list = JSON.parse(SettingsService.get(EXTRA_KEY, DEFAULT_EXTRAS));
      return Array.isArray(list) ? unique(list.map(clean)) : [];
    } catch (error) {
      return [];
    }
  }

  function assetDepartments() {
    return unique(AssetDirectory.departments().map(clean));
  }

  function renameInSheet(sheet, fields) {
    var changed = 0;
    DatabaseService.listObjects(sheet).forEach(function (row) {
      var update = {};
      fields.forEach(function (field) {
        var to = RENAMES[clean(row[field])];
        if (to) update[field] = to;
      });
      if (!Object.keys(update).length) return;
      update.id = row.id;
      DatabaseService.upsertByKey(sheet, 'id', row.id, update);
      changed += 1;
    });
    return changed;
  }

  function migrateOnce() {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(MIGRATION_PROPERTY)) return false;
    var lock = LockService.getScriptLock();
    // Another request is migrating (or holds the lock): try again on a later request.
    if (!lock.tryLock(10000)) return false;
    try {
      if (props.getProperty(MIGRATION_PROPERTY)) return false;
      var before = extras();
      var after = before.map(function (name) { return RENAMES[name] || name; });
      ADD_ONCE.forEach(function (name) {
        if (!after.some(function (item) { return item.toLowerCase() === name.toLowerCase(); })) after.push(name);
      });
      after = unique(after);
      SettingsService.set(EXTRA_KEY, JSON.stringify(after));
      var bookings = renameInSheet('bookings', ['department']);
      var members = renameInSheet('members', ['department', 'lastDepartment']);
      props.setProperty(MIGRATION_PROPERTY, Utils.nowIso());
      CacheLayer.remove(CACHE_KEY);
      if (typeof invalidateBootstrapCache_ === 'function') invalidateBootstrapCache_();
      AuditLogService.log('SYSTEM', 'DEPARTMENTS_MIGRATED', 'settings', EXTRA_KEY, { before: before, after: after, renames: RENAMES, bookingsRenamed: bookings, membersRenamed: members });
      return true;
    } finally {
      lock.releaseLock();
    }
  }

  function names() {
    Utils.safeRun('departmentsMigration', migrateOnce);
    var cached = CacheLayer.get(CACHE_KEY);
    if (cached) return cached;
    var fromAsset = assetDepartments();
    var merged = unique(fromAsset.concat(extras()));
    // An unreadable asset sheet must not hide its departments for the next hours.
    if (fromAsset.length) CacheLayer.put(CACHE_KEY, merged, CACHE_SECONDS);
    return merged;
  }

  // "บัญชี" → "ฝ่ายบัญชี", "Sales" → "ฝ่าย Sales"; also the name of the department's recordings folder.
  function label(name) {
    var text = clean(name);
    if (!text) return UNASSIGNED_FOLDER;
    if (text.indexOf('ฝ่าย') === 0) return text;
    return 'ฝ่าย' + (/^[A-Za-z0-9]/.test(text) ? ' ' : '') + text;
  }

  // The department's recordings folder: its label with "/" as "-" (a "/" breaks Drive sync on Windows).
  function folderName(name) {
    return label(name).replace(/\//g, '-');
  }

  function list() {
    return names().map(function (name) { return { name: name, label: label(name) }; });
  }

  function find(name) {
    var key = clean(name).toLowerCase();
    if (!key) return '';
    return names().filter(function (known) { return known.toLowerCase() === key; })[0] || '';
  }

  function requireKnown(name) {
    var found = find(name);
    if (!found) throw new Error('กรุณาเลือกฝ่ายจากรายการ');
    return found;
  }

  function invalidate() {
    if (typeof invalidateBootstrapCache_ === 'function') invalidateBootstrapCache_();
    CacheLayer.remove(CACHE_KEY);
  }

  function saveExtras(list) {
    SettingsService.set(EXTRA_KEY, JSON.stringify(list));
    invalidate();
  }

  function summary() {
    return { departments: list(), assetDepartments: assetDepartments(), extras: extras() };
  }

  function add(name) {
    var text = clean(name);
    if (!text) throw new Error('กรุณากรอกชื่อฝ่าย');
    if (text.length > MAX_LENGTH) throw new Error('ชื่อฝ่ายยาวเกิน ' + MAX_LENGTH + ' ตัวอักษร');
    // "/" is allowed (e.g. "บัญชีค่าใช้จ่าย/เจ้าหนี้"); its recordings folder uses "-" instead (folderName).
    if (/[\\:*?"<>|]/.test(text)) throw new Error('ชื่อฝ่ายห้ามมีเครื่องหมาย \\ : * ? " < > |');
    invalidate();
    if (find(text)) throw new Error('มีฝ่ายนี้อยู่แล้ว');
    saveExtras(extras().concat([text]));
    return summary();
  }

  // Asset departments come from the asset system and cannot be removed here; bookings that already
  // use a removed department keep its name (and its recordings folder).
  function remove(name) {
    var key = clean(name).toLowerCase();
    var current = extras();
    var kept = current.filter(function (extra) { return extra.toLowerCase() !== key; });
    if (kept.length === current.length) throw new Error('ลบได้เฉพาะฝ่ายที่ผู้ดูแลเพิ่มเอง');
    saveExtras(kept);
    return summary();
  }

  return {
    UNASSIGNED_FOLDER: UNASSIGNED_FOLDER,
    clean: clean,
    label: label,
    folderName: folderName,
    list: list,
    find: find,
    requireKnown: requireKnown,
    extras: extras,
    summary: summary,
    add: add,
    remove: remove,
    migrateOnce: migrateOnce,
    invalidate: invalidate
  };
})();
