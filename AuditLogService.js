var AuditLogService = (function () {
  // A Sheets cell holds at most 50,000 characters; a longer entry used to be lost entirely.
  var MAX_DETAILS = 45000;

  function limitText(text) {
    return text.length > MAX_DETAILS ? text.slice(0, MAX_DETAILS) + '...(truncated)' : text;
  }

  function log(actor, action, entityType, entityId, details) {
    try {
      DatabaseService.appendObject('audit_logs', {
        id: Utils.uuid(),
        timestamp: Utils.nowIso(),
        actor: actor || 'SYSTEM',
        action: action,
        entityType: entityType,
        entityId: entityId,
        details: limitText(JSON.stringify(details || {}))
      });
    } catch (error) {
      console.error('Audit log failed: ' + error.message);
    }
  }

  function listLatest(limit) {
    // Rows are appended in time order: read only the newest ones (the sheet grows with every sign-in).
    var wanted = Math.min(Number(limit) || 100, 300);
    // reverse first: rows written in the same millisecond keep their order, newest first
    return DatabaseService.listLatestObjects('audit_logs', wanted + 50)
      .reverse()
      .sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); })
      .slice(0, wanted);
  }

  return {
    log: log,
    listLatest: listLatest
  };
})();
