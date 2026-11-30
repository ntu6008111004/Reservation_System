var ValidationService = (function () {
  function requireFields(object, fields) {
    fields.forEach(function (field) {
      if (object[field] === undefined || object[field] === null || object[field] === '') {
        throw new Error('Missing required field: ' + field);
      }
    });
  }

  // Owner's rule (25 Nov 2026): no booking in the past. A meeting that has just started (up to
  // PAST_GRACE_MINUTES ago) may still be booked.
  var PAST_GRACE_MINUTES = 15;
  var PAST_MESSAGE = 'จองย้อนหลังไม่ได้ เวลาเริ่มต้องไม่ย้อนหลังเกิน ' + PAST_GRACE_MINUTES + ' นาที กรุณาเลือกเวลาใหม่';

  function validateBookingWindow(start, end, now) {
    if (isNaN(start.getTime()) || isNaN(end.getTime())) throw new Error('Invalid booking date/time');
    if (end <= start) throw new Error('End time must be after start time');
    var current = now || new Date();
    if (start.getTime() < current.getTime() - PAST_GRACE_MINUTES * 60000) throw new Error(PAST_MESSAGE);
  }

  function isEmail(value) {
    var email = String(value === undefined || value === null ? '' : value).trim();
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  return {
    requireFields: requireFields,
    validateBookingWindow: validateBookingWindow,
    PAST_GRACE_MINUTES: PAST_GRACE_MINUTES,
    isEmail: isEmail
  };
})();
