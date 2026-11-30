// The cache only speeds things up: if Google's cache service fails, reads act as a miss and
// writes are skipped, so the system keeps working (just slower).
var CacheLayer = (function () {
  function get(key) {
    try {
      var value = CacheService.getScriptCache().get(key);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      console.warn('Cache get failed: ' + error.message);
      return null;
    }
  }

  function put(key, value, seconds) {
    try {
      CacheService.getScriptCache().put(key, JSON.stringify(value), seconds || 300);
    } catch (error) {
      console.warn('Cache put failed: ' + error.message);
    }
  }

  function remove(key) {
    try {
      CacheService.getScriptCache().remove(key);
    } catch (error) {
      console.warn('Cache remove failed: ' + error.message);
    }
  }

  function test() {
    var key = 'diagnostic-cache';
    put(key, { ok: true }, 60);
    return get(key).ok === true;
  }

  return {
    get: get,
    put: put,
    remove: remove,
    test: test
  };
})();
