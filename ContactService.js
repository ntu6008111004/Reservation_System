// People invited to earlier meetings, kept so the next booking can pick them again. One shared list
// for every booking account (the owner's choice), one row per email. Names are typed once by whoever
// adds a new email (optional); the booking accounts use their own account name.
var ContactService = (function () {
  var MAX_NAME = 80;

  function clean(value, max) {
    return String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function normalizeEmail(value) {
    return String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  }

  function accountNames() {
    var names = {};
    DatabaseService.listObjects('members').forEach(function (member) {
      if (['USER', 'ADMIN'].indexOf(String(member.role)) === -1 || String(member.active) === 'false') return;
      var email = normalizeEmail(member.email);
      if (!email) return;
      names[email] = member.nickName ? member.fullName + ' (' + member.nickName + ')' : member.fullName;
    });
    return names;
  }

  // Most recently used first; booking accounts that were never invited come last.
  function list() {
    var accounts = accountNames();
    var seen = {};
    var items = DatabaseService.listObjects('contacts')
      .filter(function (row) { return ValidationService.isEmail(normalizeEmail(row.email)); })
      .map(function (row) {
        var email = normalizeEmail(row.email);
        seen[email] = true;
        return {
          email: email,
          name: clean(row.name, MAX_NAME) || accounts[email] || '',
          lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt).toISOString() : '',
          useCount: Number(row.useCount) || 0,
          account: !!accounts[email]
        };
      })
      .sort(function (a, b) { return (b.lastUsedAt || '').localeCompare(a.lastUsedAt || '') || b.useCount - a.useCount; });
    Object.keys(accounts).sort().forEach(function (email) {
      if (!seen[email]) items.push({ email: email, name: accounts[email], lastUsedAt: '', useCount: 0, account: true });
    });
    return items;
  }

  // Names typed in the form come as { email: name }; only valid emails are kept.
  function namesFrom(input) {
    var names = {};
    if (!input || typeof input !== 'object') return names;
    Object.keys(input).forEach(function (key) {
      var email = normalizeEmail(key);
      var name = clean(input[key], MAX_NAME);
      if (ValidationService.isEmail(email) && name) names[email] = name;
    });
    return names;
  }

  // Called after a booking or an attendee change: each email becomes (or stays) a contact. A name
  // typed now replaces the stored one; no name keeps it.
  function recordUsage(emails, namesInput, actor) {
    var names = namesFrom(namesInput);
    var unique = [];
    (emails || []).forEach(function (email) {
      var normalized = normalizeEmail(email);
      if (ValidationService.isEmail(normalized) && unique.indexOf(normalized) === -1) unique.push(normalized);
    });
    if (!unique.length) return { saved: 0 };
    var existing = {};
    DatabaseService.listObjects('contacts').forEach(function (row) { existing[normalizeEmail(row.email)] = row; });
    var now = Utils.nowIso();
    var updates = {};
    unique.forEach(function (email) {
      var row = existing[email];
      if (!row) return;
      var update = { email: row.email, lastUsedAt: now, useCount: (Number(row.useCount) || 0) + 1, updatedAt: now };
      if (names[email]) update.name = names[email];
      updates[row.email] = update;
    });
    // Speed: one read of the email column for all known contacts (was one read + one write per email).
    if (Object.keys(updates).length) DatabaseService.updateByKeys('contacts', 'email', updates);
    unique.forEach(function (email) {
      if (!existing[email]) {
        DatabaseService.appendObject('contacts', {
          email: email,
          name: names[email] || '',
          addedBy: actor || '',
          createdAt: now,
          updatedAt: now,
          lastUsedAt: now,
          useCount: 1
        });
      }
    });
    return { saved: unique.length };
  }

  function requireContact(emailInput) {
    var email = normalizeEmail(emailInput);
    var row = DatabaseService.listObjects('contacts').filter(function (item) { return normalizeEmail(item.email) === email; })[0];
    if (!row) throw new Error('ไม่พบอีเมลนี้ในรายชื่อ');
    return row;
  }

  function rename(emailInput, name, actor) {
    var row = requireContact(emailInput);
    var cleanName = clean(name, MAX_NAME);
    DatabaseService.upsertByKey('contacts', 'email', row.email, { email: row.email, name: cleanName, updatedAt: Utils.nowIso() });
    AuditLogService.log(actor, 'CONTACT_RENAMED', 'contact', row.email, { name: cleanName });
    return list();
  }

  function remove(emailInput, actor) {
    var row = requireContact(emailInput);
    DatabaseService.deleteByKey('contacts', 'email', row.email);
    AuditLogService.log(actor, 'CONTACT_REMOVED', 'contact', row.email, {});
    return list();
  }

  return {
    list: list,
    recordUsage: recordUsage,
    rename: rename,
    remove: remove
  };
})();
