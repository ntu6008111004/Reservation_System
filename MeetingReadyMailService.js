// One email per online meeting (owner's request, 30 Nov 2026): once the recording is in Drive and
// its summary is done, the person who booked and the co-hosts get a single email with the links
// (video, meeting folder, summary deck, summary Doc). If the meeting is not summarised (feature
// off) or the summary cannot be made, the email carries the video links only. Meetings that started
// before the summaries went live get no email. Runs in the 15-minute recordings trigger.
var MeetingReadyMailService = (function () {
  var SHEET = 'meeting_notifications';
  var LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
  // The summary normally follows the video within an hour; after this the video is sent alone.
  var MAX_WAIT_FOR_SUMMARY_MS = 24 * 60 * 60 * 1000;
  var MAX_PER_RUN = 10;

  function enabled() {
    return SettingsService.getBoolean('meeting_ready_email_enabled', true);
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function bangkok(value, pattern) {
    var date = new Date(value);
    return isNaN(date.getTime()) ? '' : Utilities.formatDate(date, 'Asia/Bangkok', pattern || 'dd/MM/yyyy HH:mm');
  }

  function sent() {
    var out = {};
    DatabaseService.listObjects(SHEET).forEach(function (row) { out[String(row.bookingId)] = row; });
    return out;
  }

  function videoIds(booking) {
    return String(booking.recordingFileId || '').split(',').map(function (id) { return id.trim(); }).filter(function (id) { return /^[A-Za-z0-9_-]+$/.test(id); });
  }

  // 'FULL' (video + summary), 'VIDEO_ONLY', or '' (wait for the summary).
  function kindFor(booking, record, now) {
    if (!MeetingSummaryService.ready() || MeetingSummaryService.optedOut(booking)) return 'VIDEO_ONLY';
    if (record && record.status === 'DONE') return 'FULL';
    if (record && record.final) return 'VIDEO_ONLY';
    var filedAt = new Date(booking.recordingSyncedAt || booking.endTime).getTime();
    return now.getTime() - filedAt > MAX_WAIT_FOR_SUMMARY_MS ? 'VIDEO_ONLY' : '';
  }

  function link(url, label) {
    return { url: url, label: label };
  }

  function list(items) {
    return items.length ? '<ul>' + items.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') + '</ul>' : '';
  }

  function message(booking, kind, record) {
    var when = bangkok(booking.startTime) + ' - ' + bangkok(booking.endTime, 'HH:mm') + ' น.';
    var summary = kind === 'FULL' && record ? record.summary || {} : {};
    var links = [];
    if (kind === 'FULL') {
      if (record.slidesUrl) links.push(link(record.slidesUrl, 'สไลด์สรุปประชุม (มีกราฟ)'));
      if (record.docUrl) links.push(link(record.docUrl, 'เอกสารสรุปประชุม'));
      if (record.notebookUrl) links.push(link(record.notebookUrl, 'ถาม NotebookLM เรื่องประชุมนี้'));
    }
    var ids = videoIds(booking);
    ids.forEach(function (id, index) { links.push(link('https://drive.google.com/file/d/' + id + '/view', 'วิดีโอบันทึกการประชุม' + (ids.length > 1 ? ' ' + (index + 1) : ''))); });
    if (booking.recordingFolderId) links.push(link('https://drive.google.com/drive/folders/' + booking.recordingFolderId, 'โฟลเดอร์ประชุม (วิดีโอและไฟล์ทั้งหมด)'));
    var decisions = (summary.decisions || []).slice(0, 5).map(function (item) { return item.decision; });
    var actions = (summary.actionItems || []).slice(0, 8).map(function (item) {
      return item.task + (item.owner ? ' — ' + item.owner : '') + (item.dueDate ? ' (กำหนด ' + item.dueDate + ')' : '');
    });
    var next = summary.nextMeeting && (summary.nextMeeting.date || (summary.nextMeeting.agenda || []).length)
      ? '<p><b>ประชุมครั้งต่อไป:</b> ' + escapeHtml(summary.nextMeeting.date || 'ยังไม่ได้นัด') + '</p>' + list(summary.nextMeeting.agenda || [])
      : '';
    var heading = kind === 'FULL' ? 'วิดีโอและสรุปการประชุมพร้อมแล้ว' : 'วิดีโอบันทึกการประชุมพร้อมแล้ว';
    var note = kind === 'FULL' || MeetingSummaryService.optedOut(booking) || !MeetingSummaryService.ready() ? ''
      : '<p style="color:#666">ระบบสรุปประชุมนี้ไม่สำเร็จ จึงส่งเฉพาะวิดีโอ</p>';
    var html = '<div style="font-family:Sarabun,Arial,sans-serif;font-size:14px;color:#222">' +
      '<h2 style="color:#1a73e8;margin:0 0 4px">' + escapeHtml(heading) + '</h2>' +
      '<p style="margin:0 0 12px"><b>' + escapeHtml(booking.title) + '</b><br>' + escapeHtml(when) + '</p>' +
      (summary.overview ? '<p><b>ภาพรวม:</b> ' + escapeHtml(summary.overview) + '</p>' : '') +
      (decisions.length ? '<p><b>ข้อสรุป</b></p>' + list(decisions) : '') +
      (actions.length ? '<p><b>งานที่ต้องทำต่อ</b></p>' + list(actions) : '') +
      next + note +
      '<p><b>ลิงก์</b></p><ul>' + links.map(function (item) { return '<li><a href="' + escapeHtml(item.url) + '">' + escapeHtml(item.label) + '</a></li>'; }).join('') + '</ul>' +
      (kind === 'FULL' ? '<p style="color:#666;font-size:12px">สรุปอัตโนมัติด้วย Gemini — อาจคลาดเคลื่อน กรุณาตรวจทานกับวิดีโอก่อนใช้อ้างอิง</p>' : '') +
      '<p style="color:#666;font-size:12px">อีเมลนี้ส่งอัตโนมัติจากระบบจองห้องประชุม ถึงผู้จองและผู้ร่วมจัดของการประชุม</p></div>';
    var text = [heading, booking.title, when, '',
      summary.overview ? 'ภาพรวม: ' + summary.overview : '',
      decisions.length ? 'ข้อสรุป:\n- ' + decisions.join('\n- ') : '',
      actions.length ? 'งานที่ต้องทำต่อ:\n- ' + actions.join('\n- ') : '',
      'ลิงก์:'].concat(links.map(function (item) { return item.label + ': ' + item.url; })).join('\n');
    return {
      subject: (kind === 'FULL' ? 'สรุปประชุม: ' : 'วิดีโอประชุม: ') + booking.title + ' (' + bangkok(booking.startTime, 'dd/MM/yyyy') + ')',
      htmlBody: html,
      body: text
    };
  }

  function record(bookingId, fields) {
    DatabaseService.upsertByKey(SHEET, 'bookingId', bookingId, Object.assign({ bookingId: bookingId }, fields));
  }

  function processPending() {
    if (!enabled()) return { skipped: true, reason: 'feature_disabled' };
    var now = new Date();
    var from = MeetingSummaryService.since().getTime();
    var already = sent();
    var shared = !SettingsService.getBoolean('meet_recordings_admin_only', true);
    var due = DatabaseService.listObjects('bookings').filter(function (booking) {
      var end = new Date(booking.endTime).getTime();
      return booking.status === 'CONFIRMED' && booking.meetingType === 'ONLINE' && videoIds(booking).length &&
        new Date(booking.startTime).getTime() >= from && end + LOOKBACK_MS >= now.getTime() &&
        !already[String(booking.id)];
    }).slice(0, MAX_PER_RUN);
    var results = due.map(function (booking) {
      var summary = MeetingSummaryService.recordFor(booking.id);
      var kind = kindFor(booking, summary, now);
      if (!kind) return { bookingId: booking.id, status: 'WAITING_FOR_SUMMARY' };
      // The links open only for people the meeting folder is shared with.
      if (!shared) {
        record(booking.id, { kind: 'SKIPPED_ADMIN_ONLY', sentAt: Utils.nowIso(), recipients: '', error: '' });
        return { bookingId: booking.id, status: 'SKIPPED_ADMIN_ONLY' };
      }
      var recipients = MeetRecordingService.bookingCoHosts(booking);
      if (!recipients.length) {
        record(booking.id, { kind: 'NO_RECIPIENT', sentAt: Utils.nowIso(), recipients: '', error: '' });
        return { bookingId: booking.id, status: 'NO_RECIPIENT' };
      }
      var mail = message(booking, kind, summary);
      var done = Utils.safeRun('sendReadyEmail', function () {
        MailApp.sendEmail({ to: recipients.join(','), subject: mail.subject, body: mail.body, htmlBody: mail.htmlBody, name: 'ระบบจองห้องประชุม' });
        return true;
      });
      if (!done.ok) return { bookingId: booking.id, status: 'ERROR', error: done.error }; // tried again next run
      record(booking.id, { kind: kind, sentAt: Utils.nowIso(), recipients: recipients.join(', '), error: '' });
      AuditLogService.log('SYSTEM', 'MEETING_READY_EMAIL_SENT', 'booking', booking.id, { bookingTitle: booking.title, kind: kind, recipients: recipients });
      return { bookingId: booking.id, status: 'SENT', kind: kind, recipients: recipients.length };
    });
    return { checked: due.length, results: results };
  }

  return {
    enabled: enabled,
    processPending: processPending
  };
})();

// Run once from the Apps Script editor (as the system account) to grant the "send email" permission.
function authorizeMeetingEmails() {
  return { remainingDailyEmails: MailApp.getRemainingDailyQuota() };
}
