// Meeting summary (added 2026-11-30, owner's request). Google Meet's own transcript and Gemini
// notes do not support Thai, so the summary is made from the RECORDING itself: once the recordings
// sync has filed the video in the meeting folder, the video is copied from Drive to the Gemini API
// (in pieces, continuing on the next trigger run if it is big), Gemini listens to the Thai speech
// and returns the topics, direction, decisions, action items with dates, follow-ups, the next
// meeting, open questions, examples and key numbers. The result goes into the meeting folder as
//   - a landscape Google Slides deck with charts (SummarySlidesService), and
//   - a Google Doc with the full summary,
// and, when configured, into a NotebookLM notebook (NotebookLmService). Everything stays in Google.
// An English Meet transcript or Gemini notes, when the meeting has them, are added as extra context.
//
// Off until an admin turns it on (setting meeting_summary_enabled) and the Script Property
// GEMINI_API_KEY holds a Gemini API key. Runs inside the 15-minute recordings trigger.
var MeetingSummaryService = (function () {
  var SHEET = 'meeting_summaries';
  var MEET_URL = 'https://meet.googleapis.com/v2/';
  var GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/';
  var GEMINI_UPLOAD_URL = 'https://generativelanguage.googleapis.com/upload/v1beta/files';
  var DRIVE_URL = 'https://www.googleapis.com/drive/v3/files/';
  var DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
  var DEFAULT_MODEL = 'gemini-3.6-flash';
  // Used when the main model's free daily quota is used up (Flash-Lite has a much larger free quota).
  var DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
  // 16 MiB pieces: a multiple of the Gemini upload granularity (8 MiB) and well under the 50 MB
  // limit of one Apps Script request.
  var CHUNK_BYTES = 16 * 1024 * 1024;
  var MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024; // Gemini file limit
  // One frame every 20 seconds at low resolution: the talk (audio, ~32 tokens a second) carries the
  // meeting; the frames catch slides shown on screen.
  var VIDEO_FPS = 0.05;
  // Free tier (owner's choice, 2026-11-30): about 250,000 input tokens a minute and ~20 requests a
  // day for Flash. A 90-minute piece is ~190,000 tokens, so a long meeting is summarised piece by
  // piece (one Gemini call per piece, at least 65 s apart) and the pieces are then merged.
  // Up to 10 meetings / 8 hours a day stays inside the daily quota.
  var SEGMENT_SECONDS = 90 * 60;
  var VIDEO_CALL_GAP_MS = 65 * 1000;
  // A short tail (up to 15 minutes) joins the last piece instead of costing a call of its own
  // (a 105-minute piece is still ~220,000 tokens).
  var TAIL_SECONDS = 15 * 60;
  var WAIT_AFTER_END_MS = 15 * 60 * 1000;
  // No recording two days after the meeting: there will not be one.
  var GIVE_UP_MS = 2 * 24 * 60 * 60 * 1000;
  var LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
  var MAX_PER_RUN = 5;
  var RUN_BUDGET_MS = 4 * 60 * 1000;
  var MAX_ATTEMPTS = 3;
  var MAX_TEXT_CHARS = 200000;
  var MAX_JSON_CELL = 45000;
  var FINAL = { DONE: true, NO_SOURCE: true, FAILED: true, SKIPPED: true };
  var PARTS_SHEET = 'meeting_summary_parts';
  // When the last call that sent video to Gemini was made in this run (the per-minute token quota).
  var lastVideoCallAt = 0;

  // ----- settings -----

  function enabled() {
    return SettingsService.getBoolean('meeting_summary_enabled', false);
  }

  // Owner's choice (30 Nov 2026): only meetings that start after the feature went live are
  // summarised; earlier meetings (job interviews among them) are never sent to Gemini.
  // Turning the feature on again later moves this date to that moment (ApiRouter).
  var DEFAULT_SINCE = '2026-11-30T04:40:00.000Z';

  function since() {
    var value = new Date(SettingsService.get('meeting_summary_since', DEFAULT_SINCE) || DEFAULT_SINCE);
    return isNaN(value.getTime()) ? new Date(DEFAULT_SINCE) : value;
  }

  function apiKey() {
    return String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  }

  function model() {
    return String(SettingsService.get('meeting_summary_model', DEFAULT_MODEL) || DEFAULT_MODEL).trim();
  }

  function fallbackModel() {
    var value = String(SettingsService.get('meeting_summary_fallback_model', DEFAULT_FALLBACK_MODEL) || '').trim();
    return value === model() ? '' : value;
  }

  // Admin page: the admin pastes the key (it is never shown again). The key is checked against the
  // Gemini API, and the models are set to ones this key can really use (model names change often).
  function versionOf(name) {
    var match = String(name).match(/gemini-(\d+(?:\.\d+)?)/);
    return match ? Number(match[1]) : 0;
  }

  function newest(names, pattern) {
    return names.filter(function (name) { return pattern.test(name); })
      .sort(function (a, b) { return versionOf(b) - versionOf(a); })[0] || '';
  }

  function setApiKey(value, actor) {
    var key = String(value === undefined || value === null ? '' : value).trim();
    var props = PropertiesService.getScriptProperties();
    if (!key) {
      props.deleteProperty('GEMINI_API_KEY');
      AuditLogService.log(actor || 'ADMIN', 'GEMINI_KEY_REMOVED', 'settings', 'GEMINI_API_KEY', {});
      return { saved: false, removed: true, status: status() };
    }
    // Older keys look like "AIza…", newer ones like "AQ.Ab8…" (with dots).
    if (!/^[A-Za-z0-9_.\-]{20,200}$/.test(key)) throw new Error('รูปแบบ API key ไม่ถูกต้อง กรุณาคัดลอกจาก aistudio.google.com/apikey อีกครั้ง');
    var response = UrlFetchApp.fetch(GEMINI_URL + 'models?pageSize=1000', { headers: { 'x-goog-api-key': key }, muteHttpExceptions: true });
    var code = response.getResponseCode();
    if (code === 400 || code === 401 || code === 403) throw new Error('Google ไม่รับ API key นี้ (' + code + ') กรุณาตรวจว่าคัดลอกครบ หรือสร้าง key ใหม่');
    var available = code === 200 ? (JSON.parse(response.getContentText() || '{}').models || [])
      .filter(function (item) { return (item.supportedGenerationMethods || []).indexOf('generateContent') !== -1; })
      .map(function (item) { return String(item.name).replace(/^models\//, ''); }) : [];
    if (code !== 200) throw new Error('ตรวจ API key ไม่สำเร็จ (Gemini ' + code + ') ลองใหม่อีกครั้ง');
    props.setProperty('GEMINI_API_KEY', key);
    // Keep the configured models when this key can use them, otherwise the newest Flash / Flash-Lite.
    var main = available.indexOf(model()) !== -1 ? model() : newest(available, /^gemini-[\d.]+-flash$/);
    var backup = available.indexOf(String(SettingsService.get('meeting_summary_fallback_model', DEFAULT_FALLBACK_MODEL) || '')) !== -1
      ? String(SettingsService.get('meeting_summary_fallback_model', DEFAULT_FALLBACK_MODEL))
      : newest(available, /^gemini-[\d.]+-flash-lite$/);
    if (main) SettingsService.set('meeting_summary_model', main);
    SettingsService.set('meeting_summary_fallback_model', backup && backup !== main ? backup : '');
    AuditLogService.log(actor || 'ADMIN', 'GEMINI_KEY_SET', 'settings', 'GEMINI_API_KEY', { model: main, fallbackModel: backup, modelsAvailable: available.length });
    if (!main) throw new Error('บันทึก key แล้ว แต่ key นี้ไม่มีรุ่น Gemini Flash ให้ใช้ กรุณาตรวจโปรเจกต์ใน AI Studio');
    return { saved: true, model: main, fallbackModel: backup, status: status() };
  }

  function status() {
    return { enabled: enabled(), since: since().toISOString(), apiKeySet: !!apiKey(), model: model(), fallbackModel: fallbackModel(), notebookLm: NotebookLmService.status() };
  }

  // ----- helpers -----

  function auth(extra) {
    return Object.assign({ Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, extra || {});
  }

  function gemini(extra) {
    return Object.assign({ 'x-goog-api-key': apiKey() }, extra || {});
  }

  function text(value) {
    return String(value === undefined || value === null ? '' : value).trim();
  }

  function list(value) {
    return Array.isArray(value) ? value : [];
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

  function checked(response, label) {
    var code = response.getResponseCode();
    if (code < 200 || code >= 300) throw new Error(label + ' ' + code + ': ' + String(response.getContentText()).slice(0, 500));
    return response;
  }

  function json(response, label) {
    var body = checked(response, label).getContentText();
    return body ? JSON.parse(body) : {};
  }

  function header(response, name) {
    var headers = response.getHeaders ? response.getHeaders() : {};
    var wanted = name.toLowerCase();
    var key = Object.keys(headers || {}).filter(function (item) { return item.toLowerCase() === wanted; })[0];
    return key ? String(headers[key]) : '';
  }

  // ----- the record of each meeting -----

  function rows() {
    var byBooking = {};
    DatabaseService.listObjects(SHEET).forEach(function (row) { byBooking[String(row.bookingId)] = row; });
    return byBooking;
  }

  function save(bookingId, fields) {
    var record = { bookingId: bookingId, updatedAt: Utils.nowIso() };
    Object.keys(fields).forEach(function (key) { record[key] = fields[key]; });
    DatabaseService.upsertByKey(SHEET, 'bookingId', bookingId, record);
    return record;
  }

  // The summary of each 90-minute piece, kept until the whole meeting is merged.
  function partKey(bookingId, index) {
    return bookingId + '#' + index;
  }

  function partsFor(bookingId) {
    var out = {};
    DatabaseService.listObjects(PARTS_SHEET).forEach(function (row) {
      if (String(row.bookingId) !== String(bookingId)) return;
      try {
        out[Number(row.index)] = JSON.parse(row.json);
      } catch (error) {
        // a damaged piece is summarised again
      }
    });
    return out;
  }

  function savePart(bookingId, index, summary) {
    DatabaseService.upsertByKey(PARTS_SHEET, 'key', partKey(bookingId, index), {
      key: partKey(bookingId, index), bookingId: bookingId, index: index, json: JSON.stringify(summary).slice(0, MAX_JSON_CELL), createdAt: Utils.nowIso()
    });
  }

  function clearParts(bookingId) {
    Object.keys(partsFor(bookingId)).forEach(function (index) { DatabaseService.deleteByKey(PARTS_SHEET, 'key', partKey(bookingId, index)); });
  }

  function resetUpload() {
    return { uploadUrl: '', uploadOffset: 0, geminiFile: '', geminiFileUri: '' };
  }

  // ----- the video: Drive → Gemini Files API (resumable, may span several runs) -----

  function recordingFileId(booking) {
    return String(booking.recordingFileId || '').split(',').map(function (id) { return id.trim(); }).filter(Boolean)[0] || '';
  }

  function driveMeta(fileId) {
    return json(UrlFetchApp.fetch(DRIVE_URL + encodeURIComponent(fileId) + '?fields=id,name,size,mimeType&supportsAllDrives=true', {
      headers: auth(), muteHttpExceptions: true
    }), 'Drive');
  }

  function startUpload(meta, booking) {
    var response = checked(UrlFetchApp.fetch(GEMINI_UPLOAD_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: gemini({
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(meta.size),
        'X-Goog-Upload-Header-Content-Type': meta.mimeType || 'video/mp4'
      }),
      muteHttpExceptions: true,
      payload: JSON.stringify({ file: { display_name: 'meeting-' + booking.id } })
    }), 'Gemini upload start');
    var url = header(response, 'X-Goog-Upload-URL');
    if (!url) throw new Error('Gemini upload start: no upload URL returned');
    return url;
  }

  // Sends pieces until the file is complete or the time is up. Returns the Gemini file when done.
  function uploadPieces(booking, record, deadline) {
    var size = Number(record.videoSize);
    var offset = Number(record.uploadOffset) || 0;
    while (offset < size) {
      if (Date.now() > deadline) return null;
      var end = Math.min(offset + CHUNK_BYTES, size) - 1;
      var bytes = checked(UrlFetchApp.fetch(DRIVE_URL + encodeURIComponent(record.videoFileId) + '?alt=media&supportsAllDrives=true', {
        headers: auth({ Range: 'bytes=' + offset + '-' + end }), muteHttpExceptions: true
      }), 'Drive download').getContent();
      var last = end + 1 >= size;
      var response = checked(UrlFetchApp.fetch(record.uploadUrl, {
        method: 'post',
        contentType: 'application/octet-stream',
        headers: gemini({ 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload', 'X-Goog-Upload-Offset': String(offset) }),
        muteHttpExceptions: true,
        payload: bytes
      }), 'Gemini upload');
      offset = end + 1;
      record.uploadOffset = offset;
      save(booking.id, { uploadOffset: offset, status: 'UPLOADING' });
      if (last) {
        var body = JSON.parse(response.getContentText() || '{}');
        if (!body.file || !body.file.name) throw new Error('Gemini upload: no file returned after the last piece');
        return body.file;
      }
    }
    return null;
  }

  function geminiFile(name) {
    var response = UrlFetchApp.fetch(GEMINI_URL + name, { headers: gemini(), muteHttpExceptions: true });
    if (response.getResponseCode() === 404) return { state: 'GONE' };
    return json(response, 'Gemini file');
  }

  function deleteGeminiFile(name) {
    return UrlFetchApp.fetch(GEMINI_URL + name, { method: 'delete', headers: gemini(), muteHttpExceptions: true }).getResponseCode();
  }

  // ----- extra context: an (English) Meet transcript or Gemini notes, when the meeting has them -----

  function exportDocText(documentId) {
    return checked(UrlFetchApp.fetch(DRIVE_URL + encodeURIComponent(documentId) + '/export?mimeType=text%2Fplain&supportsAllDrives=true', {
      headers: auth(), muteHttpExceptions: true
    }), 'Drive export').getContentText();
  }

  function extraContext(booking) {
    var parts = [];
    var sources = [];
    var records = Utils.safeRun('conferenceRecords', function () {
      var filter = booking.meetSpaceName ? 'space.name = "' + booking.meetSpaceName + '"' : 'space.meeting_code = "' + booking.meetCode + '"';
      return MeetSpaceService.request(MEET_URL + 'conferenceRecords?filter=' + encodeURIComponent(filter) + '&pageSize=25', 'get').conferenceRecords || [];
    });
    (records.ok ? records.result : []).forEach(function (record) {
      [['transcripts', 'Transcript'], ['smartNotes', 'Notes by Gemini']].forEach(function (kind) {
        var found = Utils.safeRun(kind[0], function () { return MeetSpaceService.request(MEET_URL + record.name + '/' + kind[0], 'get')[kind[0]] || []; });
        (found.ok ? found.result : []).forEach(function (item) {
          var doc = item.docsDestination && item.docsDestination.document;
          if (!doc) return;
          sources.push({ documentId: doc, name: kind[1] });
          var exported = Utils.safeRun('export' + kind[1], function () { return exportDocText(doc); });
          if (exported.ok && text(exported.result)) parts.push('=== ' + kind[1] + ' (จาก Google Meet อาจเป็นภาษาอังกฤษหรือไม่ครบ) ===\n' + text(exported.result));
        });
      });
    });
    var joined = parts.join('\n\n');
    return { text: joined.length > MAX_TEXT_CHARS ? joined.slice(0, MAX_TEXT_CHARS) : joined, sources: sources };
  }

  // ----- Gemini summary -----

  var SCHEMA = {
    type: 'OBJECT',
    properties: {
      overview: { type: 'STRING', description: 'ภาพรวมการประชุม 2-4 ประโยค' },
      participants: { type: 'ARRAY', items: { type: 'STRING' }, description: 'ชื่อผู้พูดเท่าที่ระบุได้' },
      topics: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            timestamp: { type: 'STRING', description: 'เวลาในวิดีโอที่เริ่มคุยหัวข้อนี้ รูปแบบ mm:ss หรือ h:mm:ss' },
            summary: { type: 'STRING', description: 'สาระที่คุยกันในหัวข้อนี้ กระชับ' },
            direction: { type: 'STRING', description: 'แนวทาง/ทิศทางที่ที่ประชุมเลือก' },
            share: { type: 'NUMBER', description: 'สัดส่วนเวลาที่ใช้คุยหัวข้อนี้ เป็นเปอร์เซ็นต์ (รวมทุกหัวข้อประมาณ 100)' }
          },
          required: ['name', 'summary']
        }
      },
      decisions: { type: 'ARRAY', items: { type: 'OBJECT', properties: { decision: { type: 'STRING' }, detail: { type: 'STRING' } }, required: ['decision'] } },
      actionItems: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            task: { type: 'STRING' },
            owner: { type: 'STRING', description: 'ผู้รับผิดชอบ ถ้าไม่ได้ระบุให้เว้นว่าง' },
            dueDate: { type: 'STRING', description: 'กำหนดส่ง YYYY-MM-DD ถ้ามีการพูดถึง ไม่งั้นเว้นว่าง' }
          },
          required: ['task']
        }
      },
      updates: {
        type: 'ARRAY',
        description: 'เรื่องที่ตกลงว่าจะกลับมาอัปเดตอีกครั้ง และเมื่อไร',
        items: { type: 'OBJECT', properties: { topic: { type: 'STRING' }, when: { type: 'STRING' }, detail: { type: 'STRING' } }, required: ['topic'] }
      },
      nextMeeting: {
        type: 'OBJECT',
        properties: {
          date: { type: 'STRING', description: 'วันประชุมครั้งต่อไปถ้ามีการนัด (YYYY-MM-DD หรือคำบรรยาย) ไม่งั้นเว้นว่าง' },
          agenda: { type: 'ARRAY', items: { type: 'STRING' }, description: 'เรื่องที่จะคุยครั้งต่อไป' }
        }
      },
      openQuestions: { type: 'ARRAY', description: 'คำถามทิ้งท้าย / เรื่องที่ยังไม่ได้ข้อสรุป', items: { type: 'STRING' } },
      examples: { type: 'ARRAY', description: 'ตัวอย่างหรือกรณีที่ยกมาประกอบในที่ประชุม', items: { type: 'STRING' } },
      keyNumbers: {
        type: 'ARRAY',
        description: 'ตัวเลขสำคัญที่พูดถึง (ยอด งบ เป้า จำนวน) ใช้ทำกราฟ',
        items: { type: 'OBJECT', properties: { label: { type: 'STRING' }, value: { type: 'NUMBER' }, unit: { type: 'STRING' } }, required: ['label', 'value'] }
      }
    },
    required: ['overview', 'topics', 'decisions', 'actionItems', 'openQuestions']
  };

  function meetingFacts(booking) {
    return [
      'หัวข้อการประชุมตอนจอง: ' + text(booking.title),
      'วันเวลา: ' + bangkok(booking.startTime, 'EEEE dd/MM/yyyy HH:mm') + ' - ' + bangkok(booking.endTime, 'HH:mm') + ' (เวลาไทย)',
      'ผู้จัด: ' + text(booking.requesterName),
      booking.notes ? 'หมายเหตุตอนจอง: ' + text(booking.notes) : ''
    ].join('\n');
  }

  var RULES = [
    'สรุปเป็นภาษาไทย แบบกระชับ เน้นเนื้อหา ไม่เล่าซ้ำทีละคน ใช้เฉพาะสิ่งที่พูดในการประชุมเท่านั้น ห้ามเดา',
    'ถ้าเรื่องไหนไม่มีในการประชุมให้คืนรายการว่างหรือข้อความว่าง',
    'ต้องบอก: คุยเรื่องอะไร (หัวข้อ พร้อมเวลาในวิดีโอ), แนวทาง/ทิศทางของแต่ละหัวข้อ, ได้ข้อสรุปอะไร,',
    'งานที่ต้องทำ ใครรับผิดชอบ เมื่อไร, เรื่องที่นัดอัปเดตอีกครั้งและวันไหน, ประชุมครั้งต่อไปจะคุยเรื่องอะไร,',
    'คำถามทิ้งท้าย, ตัวอย่างที่ยกมา, ตัวเลขสำคัญที่พูดถึง (สำหรับทำกราฟ)',
    'วันที่ที่พูดแบบสัมพัทธ์ (เช่น "ศุกร์หน้า") ให้แปลงเป็นวันที่จริงโดยนับจากวันประชุม'
  ].join('\n');

  // piece: { index, count, from, to } in seconds of the video (count 1 = the whole meeting).
  function prompt(booking, context, piece) {
    var part = piece && piece.count > 1
      ? 'นี่คือช่วงที่ ' + (piece.index + 1) + ' จาก ' + piece.count + ' ของวิดีโอ (นาทีที่ ' + Math.floor(piece.from / 60) + ' ถึง ' + Math.ceil(piece.to / 60) +
        ') สรุปเฉพาะช่วงนี้ ให้เวลาในวิดีโอนับจากต้นวิดีโอ และ share เป็นสัดส่วนภายในช่วงนี้'
      : '';
    return [
      'คุณเป็นเลขานุการที่ประชุม ฟังวิดีโอบันทึกการประชุมนี้ (ผู้พูดส่วนใหญ่พูดภาษาไทย)',
      RULES,
      part,
      '',
      meetingFacts(booking),
      context ? '\nข้อมูลเสริม:\n' + context : ''
    ].join('\n');
  }

  function mergePrompt(booking, pieces, context) {
    return [
      'คุณเป็นเลขานุการที่ประชุม ด้านล่างคือสรุปของการประชุมเดียวกันที่แบ่งเป็น ' + pieces.length + ' ช่วงต่อเนื่อง (JSON)',
      'รวมเป็นสรุปเดียวของทั้งการประชุม: รวมหัวข้อที่ต่อเนื่องกันข้ามช่วง ตัดเรื่องซ้ำ ข้อสรุป/งานที่เปลี่ยนในช่วงหลังให้ใช้ของช่วงหลัง',
      'share ให้คิดเป็นสัดส่วนเวลาของทั้งการประชุม (ช่วงทุกช่วงยาวเท่ากันยกเว้นช่วงสุดท้าย) เก็บเวลาในวิดีโอของแต่ละหัวข้อไว้',
      RULES,
      '',
      meetingFacts(booking),
      context ? '\nข้อมูลเสริม:\n' + context : '',
      '',
      pieces.map(function (piece, index) { return '=== ช่วงที่ ' + (index + 1) + ' ===\n' + JSON.stringify(piece); }).join('\n')
    ].join('\n');
  }

  function quotaError(message) {
    var error = new Error(message);
    error.quota = true;
    return error;
  }

  // One Gemini call; when the main model's (free) quota is used up, the fallback model is tried.
  function callGemini(parts) {
    var models = [model(), fallbackModel()].filter(Boolean);
    var lastQuota = '';
    for (var i = 0; i < models.length; i++) {
      var response = UrlFetchApp.fetch(GEMINI_URL + 'models/' + encodeURIComponent(models[i]) + ':generateContent', {
        method: 'post',
        contentType: 'application/json',
        headers: gemini(),
        muteHttpExceptions: true,
        payload: JSON.stringify({
          contents: [{ role: 'user', parts: parts }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, mediaResolution: 'MEDIA_RESOLUTION_LOW' }
        })
      });
      if (response.getResponseCode() === 429) {
        lastQuota = models[i] + ': ' + String(response.getContentText()).slice(0, 300);
        continue;
      }
      var data = json(response, 'Gemini API');
      var candidate = (data.candidates || [])[0] || {};
      var part = ((candidate.content || {}).parts || []).filter(function (item) { return item.text; })[0];
      if (!part) throw new Error('Gemini ไม่ได้ส่งสรุปกลับมา (' + (candidate.finishReason || (data.promptFeedback && data.promptFeedback.blockReason) || 'no candidate') + ')');
      var summary = normalize(JSON.parse(part.text));
      summary.modelUsed = models[i];
      return summary;
    }
    throw quotaError('โควต้า Gemini (ฟรี) หมดชั่วคราว ระบบจะทำต่อในรอบถัดไป — ' + lastQuota);
  }

  // Waits for the per-minute token quota between video calls, if this run still has time.
  function videoCallReady(deadline) {
    // A video call can take a minute or more: never start one the run cannot finish.
    if (Date.now() + 90000 > deadline) return false;
    var wait = lastVideoCallAt + VIDEO_CALL_GAP_MS - Date.now();
    if (!lastVideoCallAt || wait <= 0) return true;
    if (Date.now() + wait + 90000 > deadline) return false;
    Utilities.sleep(wait);
    return true;
  }

  function generatePiece(booking, file, piece, context) {
    var metadata = { fps: VIDEO_FPS };
    if (piece.count > 1) {
      metadata.startOffset = Math.floor(piece.from) + 's';
      metadata.endOffset = Math.ceil(piece.to) + 's';
    }
    lastVideoCallAt = Date.now();
    return callGemini([
      { fileData: { mimeType: file.mimeType || 'video/mp4', fileUri: file.uri }, videoMetadata: metadata },
      { text: prompt(booking, piece.count > 1 ? '' : context, piece) }
    ]);
  }

  function merge(booking, pieces, context) {
    return callGemini([{ text: mergePrompt(booking, pieces, context) }]);
  }

  // Text only (no video): Meet's own transcript/notes.
  function generate(booking, file, context) {
    return callGemini([{ text: prompt(booking, context, null) }]);
  }

  // Length of the video in seconds: from Gemini's file details, else the booked time + 30 minutes.
  function videoSeconds(file, booking) {
    var reported = parseFloat(String((file.videoMetadata || {}).videoDuration || '').replace(/s$/, ''));
    if (reported > 0) return reported;
    var booked = (new Date(booking.endTime) - new Date(booking.startTime)) / 1000;
    return Math.max(60, (isFinite(booked) ? booked : 3600) + 1800);
  }

  function normalize(raw) {
    var summary = raw || {};
    var next = summary.nextMeeting || {};
    var topics = list(summary.topics).map(function (topic) {
      return { name: text(topic.name), timestamp: text(topic.timestamp), summary: text(topic.summary), direction: text(topic.direction), share: Math.max(0, Number(topic.share) || 0) };
    }).filter(function (topic) { return topic.name; });
    var total = topics.reduce(function (sum, topic) { return sum + topic.share; }, 0);
    if (total > 0) topics.forEach(function (topic) { topic.share = Math.round(topic.share * 100 / total); });
    return {
      overview: text(summary.overview),
      participants: list(summary.participants).map(text).filter(Boolean),
      topics: topics,
      decisions: list(summary.decisions).map(function (item) { return { decision: text(item.decision), detail: text(item.detail) }; }).filter(function (item) { return item.decision; }),
      actionItems: list(summary.actionItems).map(function (item) { return { task: text(item.task), owner: text(item.owner), dueDate: text(item.dueDate) }; }).filter(function (item) { return item.task; }),
      updates: list(summary.updates).map(function (item) { return { topic: text(item.topic), when: text(item.when), detail: text(item.detail) }; }).filter(function (item) { return item.topic; }),
      nextMeeting: { date: text(next.date), agenda: list(next.agenda).map(text).filter(Boolean) },
      openQuestions: list(summary.openQuestions).map(text).filter(Boolean),
      examples: list(summary.examples).map(text).filter(Boolean),
      keyNumbers: list(summary.keyNumbers).map(function (item) { return { label: text(item.label), value: Number(item.value), unit: text(item.unit) }; })
        .filter(function (item) { return item.label && isFinite(item.value); })
    };
  }

  // ----- the Google Doc (full text, portrait) -----

  function table(headers, rowsIn) {
    if (!rowsIn.length) return '<p>-</p>';
    return '<table border="1" cellpadding="6" style="border-collapse:collapse;width:100%">' +
      '<tr>' + headers.map(function (item) { return '<th style="background:#e8f0fe">' + escapeHtml(item) + '</th>'; }).join('') + '</tr>' +
      rowsIn.map(function (row) { return '<tr>' + row.map(function (cell) { return '<td>' + escapeHtml(cell || '-') + '</td>'; }).join('') + '</tr>'; }).join('') +
      '</table>';
  }

  function bullets(items) {
    return items.length ? '<ul>' + items.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join('') + '</ul>' : '<p>-</p>';
  }

  function textBars(rowsIn, suffix) {
    if (!rowsIn.length) return '';
    var max = rowsIn.reduce(function (top, row) { return Math.max(top, Math.abs(row.value)); }, 0) || 1;
    return '<table cellpadding="3">' + rowsIn.map(function (row) {
      return '<tr><td>' + escapeHtml(row.label) + '</td><td><span style="color:#1a73e8">' + new Array(Math.max(1, Math.round(Math.abs(row.value) * 20 / max)) + 1).join('█') +
        '</span> ' + escapeHtml(String(row.value) + (suffix || row.unit || '')) + '</td></tr>';
    }).join('') + '</table>';
  }

  function footerText(context) {
    return 'สรุปอัตโนมัติด้วย Gemini (' + model() + ') จากวิดีโอบันทึกการประชุม' + (context ? ' และบันทึกของ Google Meet' : '') +
      ' เมื่อ ' + bangkok(new Date()) + ' — AI อาจสรุปคลาดเคลื่อน กรุณาตรวจทานกับวิดีโอก่อนใช้อ้างอิง';
  }

  function renderHtml(booking, s, footer, links) {
    var meta = [
      ['วันเวลา', bangkok(booking.startTime) + ' - ' + bangkok(booking.endTime, 'HH:mm') + ' น.'],
      ['ผู้จัด', text(booking.requesterName) + (booking.requesterEmail ? ' (' + booking.requesterEmail + ')' : '')],
      ['ฝ่าย', DepartmentService.label(booking.department)],
      ['ความสำคัญ', BookingService.priorityLabel(booking.priority) || '-'],
      ['ผู้เข้าร่วม', s.participants.join(', ') || '-']
    ];
    var shares = s.topics.filter(function (topic) { return topic.share > 0; }).map(function (topic) { return { label: topic.name, value: topic.share }; });
    return '<html><head><meta charset="utf-8"></head><body style="font-family:Sarabun,Arial,sans-serif">' +
      '<h1>สรุปประชุม: ' + escapeHtml(booking.title) + '</h1>' + table(['รายการ', 'รายละเอียด'], meta) +
      (links && links.slidesUrl ? '<p>สไลด์สรุป (แนวนอน มีกราฟ): <a href="' + escapeHtml(links.slidesUrl) + '">' + escapeHtml(links.slidesUrl) + '</a></p>' : '') +
      '<h2>ภาพรวม</h2><p>' + escapeHtml(s.overview || '-') + '</p>' +
      '<h2>หัวข้อที่คุย และแนวทาง/ทิศทาง</h2>' +
      table(['เวลา', 'หัวข้อ', 'สาระสำคัญ', 'แนวทาง / ทิศทาง'], s.topics.map(function (t) { return [t.timestamp, t.name, t.summary, t.direction]; })) +
      (shares.length ? '<h3>สัดส่วนเวลาที่คุยแต่ละหัวข้อ</h3>' + textBars(shares, '%') : '') +
      '<h2>ข้อสรุปที่ได้</h2>' + table(['ข้อสรุป', 'รายละเอียด / เหตุผล'], s.decisions.map(function (d) { return [d.decision, d.detail]; })) +
      '<h2>งานที่ต้องทำต่อ</h2>' + table(['งาน', 'ผู้รับผิดชอบ', 'กำหนด'], s.actionItems.map(function (a) { return [a.task, a.owner, a.dueDate]; })) +
      '<h2>นัดอัปเดต / ติดตามผล</h2>' + table(['เรื่อง', 'เมื่อไร', 'รายละเอียด'], s.updates.map(function (u) { return [u.topic, u.when, u.detail]; })) +
      '<h2>ประชุมครั้งต่อไป</h2><p>วันที่: ' + escapeHtml(s.nextMeeting.date || 'ยังไม่ได้นัด') + '</p>' + bullets(s.nextMeeting.agenda) +
      '<h2>คำถามทิ้งท้าย / เรื่องที่ยังค้าง</h2>' + bullets(s.openQuestions) +
      (s.examples.length ? '<h2>ตัวอย่างที่ยกมาในที่ประชุม</h2>' + bullets(s.examples) : '') +
      // a table, not bars: the numbers are often in different units
      (s.keyNumbers.length ? '<h2>ตัวเลขสำคัญ</h2>' + table(['รายการ', 'ค่า'], s.keyNumbers.map(function (k) { return [k.label, String(k.value) + (k.unit ? ' ' + k.unit : '')]; })) : '') +
      '<hr><p style="color:#666;font-size:9pt">' + escapeHtml(footer) + '</p></body></html>';
  }

  function uploadDoc(name, html, folderId) {
    var boundary = 'summary' + Utils.uuid().replace(/-/g, '');
    var metadata = { name: name, mimeType: 'application/vnd.google-apps.document', parents: [folderId] };
    var body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata) +
      '\r\n--' + boundary + '\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n' + html + '\r\n--' + boundary + '--';
    var created = json(UrlFetchApp.fetch(DRIVE_UPLOAD_URL + '?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink', {
      method: 'post',
      contentType: 'multipart/related; boundary=' + boundary,
      headers: auth(),
      muteHttpExceptions: true,
      payload: Utilities.newBlob(body).getBytes() // bytes: Thai text must reach Drive as UTF-8
    }), 'Drive (summary Doc)');
    return { id: created.id, url: created.webViewLink || 'https://docs.google.com/document/d/' + created.id + '/edit' };
  }

  function trash(fileId) {
    return UrlFetchApp.fetch(DRIVE_URL + encodeURIComponent(fileId) + '?supportsAllDrives=true', {
      method: 'patch', contentType: 'application/json', headers: auth(), muteHttpExceptions: true, payload: JSON.stringify({ trashed: true })
    }).getResponseCode();
  }

  function fileName(prefix, booking) {
    return prefix + ' ' + bangkok(booking.startTime, 'ddMMyyyy') + ' - ' + text(booking.title).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 120);
  }

  // Summary → Slides + Doc (+ NotebookLM) in the meeting folder; returns the fields to save.
  function publish(booking, previous, summary, context, file, pieceCount) {
    var folder = MeetRecordingService.meetingFolderFor(booking);
    var footer = footerText(context.text);
    var slides = SummarySlidesService.create(fileName('สไลด์สรุปประชุม', booking), folder.getId(), booking, summary, footer);
    var doc = uploadDoc(fileName('สรุปประชุม', booking), renderHtml(booking, summary, footer, { slidesUrl: slides.url }), folder.getId());
    [previous && previous.docId, previous && previous.slidesId].forEach(function (old) {
      if (old && old !== doc.id && old !== slides.id) Utils.safeRun('trashOldSummary', function () { return trash(old); });
    });
    var notebook = Utils.safeRun('notebookLm', function () {
      return NotebookLmService.publish(booking, [{ documentId: doc.id, name: 'สรุปประชุม' }].concat(context.sources));
    });
    var summaryJson = JSON.stringify(summary);
    return {
      status: 'DONE',
      model: summary.modelUsed || model(),
      docId: doc.id,
      docUrl: doc.url,
      slidesId: slides.id,
      slidesUrl: slides.url,
      notebookUrl: notebook.ok && notebook.result && notebook.result.url || '',
      notebookStatus: notebook.ok ? (notebook.result && notebook.result.status || '') : 'ERROR: ' + notebook.error,
      sourceKind: [file ? 'VIDEO' + (pieceCount > 1 ? 'x' + pieceCount : '') : '', context.text ? 'MEET_TEXT' : ''].filter(Boolean).join('+'),
      summaryJson: summaryJson.length > MAX_JSON_CELL ? summaryJson.slice(0, MAX_JSON_CELL) : summaryJson,
      error: ''
    };
  }

  // ----- one step for one meeting (the work may take several trigger runs) -----

  function step(booking, previous, now, deadline) {
    var record = Object.assign({ attempts: 0, uploadOffset: 0 }, previous || {});
    var createdAt = record.createdAt || Utils.nowIso();
    var endedFor = now.getTime() - new Date(booking.endTime).getTime();
    var fileId = recordingFileId(booking);
    var phase = 'upload';
    try {
      if (!fileId) {
        if (endedFor < GIVE_UP_MS) {
          save(booking.id, { status: 'WAITING', createdAt: createdAt, error: '' });
          return { bookingId: booking.id, status: 'WAITING', reason: 'recording_not_filed_yet' };
        }
        // No video: summarise from Meet's text if there is any, otherwise give up.
        var onlyText = extraContext(booking);
        if (!onlyText.text) {
          save(booking.id, { status: 'NO_SOURCE', createdAt: createdAt, error: 'ไม่มีวิดีโอบันทึกการประชุม (หรือยังไม่ได้เปิดบันทึก)' });
          return { bookingId: booking.id, status: 'NO_SOURCE' };
        }
        var fromText = publish(booking, previous, generate(booking, null, onlyText.text), onlyText, null);
        fromText.attempts = Number(record.attempts) + 1;
        fromText.createdAt = createdAt;
        save(booking.id, fromText);
        return { bookingId: booking.id, status: 'DONE', slidesUrl: fromText.slidesUrl, docUrl: fromText.docUrl };
      }

      // 1. copy the video to Gemini (continues where the last run stopped)
      if (!record.geminiFile) {
        if (!record.uploadUrl || String(record.videoFileId) !== fileId) {
          var meta = driveMeta(fileId);
          var size = Number(meta.size) || 0;
          if (!size) throw new Error('ไฟล์วิดีโอว่างหรืออ่านขนาดไม่ได้');
          if (size > MAX_VIDEO_BYTES) throw new Error('วิดีโอใหญ่เกิน 2 GB (ขีดจำกัดของ Gemini) — ' + Math.round(size / 1048576) + ' MB');
          record.videoFileId = fileId;
          record.videoSize = size;
          record.uploadOffset = 0;
          record.uploadUrl = startUpload(meta, booking);
          save(booking.id, { status: 'UPLOADING', videoFileId: fileId, videoSize: size, uploadUrl: record.uploadUrl, uploadOffset: 0, createdAt: createdAt, error: '' });
        }
        var uploaded = uploadPieces(booking, record, deadline);
        if (!uploaded) {
          return { bookingId: booking.id, status: 'UPLOADING', uploadedMB: Math.round(Number(record.uploadOffset) / 1048576), totalMB: Math.round(Number(record.videoSize) / 1048576) };
        }
        record.geminiFile = uploaded.name;
        record.geminiFileUri = uploaded.uri;
        save(booking.id, { status: 'PROCESSING', geminiFile: uploaded.name, geminiFileUri: uploaded.uri || '', uploadUrl: '' });
      }

      // 2. wait until Gemini has processed the video (checked again on the next run if needed)
      var file = geminiFile(record.geminiFile);
      while (file.state === 'PROCESSING' && Date.now() + 15000 < deadline) {
        Utilities.sleep(5000);
        file = geminiFile(record.geminiFile);
      }
      if (file.state === 'GONE' || file.state === 'FAILED') {
        // expired (Gemini keeps files 48 h) or could not be read: start the copy again
        save(booking.id, Object.assign(resetUpload(), { status: 'WAITING', error: 'Gemini file ' + file.state + ' — จะส่งวิดีโอใหม่' }));
        if (file.state === 'FAILED') throw new Error('Gemini อ่านไฟล์วิดีโอไม่ได้ (FAILED)');
        return { bookingId: booking.id, status: 'WAITING', reason: 'gemini_file_' + file.state.toLowerCase() };
      }
      if (file.state !== 'ACTIVE') return { bookingId: booking.id, status: 'PROCESSING' };

      // 3. summarise piece by piece (90 minutes each), then merge, then publish
      phase = 'summarize';
      var video = { uri: file.uri || record.geminiFileUri, mimeType: file.mimeType };
      var seconds = videoSeconds(file, booking);
      var count = Math.max(1, Math.ceil((seconds - TAIL_SECONDS) / SEGMENT_SECONDS));
      var context = extraContext(booking);
      var pieces = partsFor(booking.id);
      for (var index = 0; index < count; index++) {
        if (pieces[index]) continue;
        if (!videoCallReady(deadline)) {
          save(booking.id, { status: 'SUMMARIZING', error: '' });
          return { bookingId: booking.id, status: 'SUMMARIZING', piecesDone: Object.keys(pieces).length, pieces: count };
        }
        var piece = { index: index, count: count, from: index * SEGMENT_SECONDS, to: index === count - 1 ? seconds : (index + 1) * SEGMENT_SECONDS };
        pieces[index] = generatePiece(booking, video, piece, context.text);
        if (count > 1) {
          savePart(booking.id, index, pieces[index]);
          save(booking.id, { status: 'SUMMARIZING', error: '' });
        }
      }
      var ordered = [];
      for (var at = 0; at < count; at++) ordered.push(pieces[at]);
      var summary = count === 1 ? ordered[0] : merge(booking, ordered, context.text);
      var result = publish(booking, previous, summary, context, file, count);
      if (count > 1) Utils.safeRun('clearSummaryParts', function () { return clearParts(booking.id); });
      Utils.safeRun('deleteGeminiFile', function () { return deleteGeminiFile(record.geminiFile); });
      result.attempts = Number(record.attempts) + 1;
      result.createdAt = createdAt;
      Object.assign(result, resetUpload());
      save(booking.id, result);
      AuditLogService.log('SYSTEM', 'MEETING_SUMMARY_CREATED', 'booking', booking.id, {
        bookingTitle: booking.title, slidesUrl: result.slidesUrl, docUrl: result.docUrl, model: result.model,
        sourceKind: result.sourceKind, pieces: count, topics: summary.topics.length, actionItems: summary.actionItems.length,
        notebook: result.notebookUrl || result.notebookStatus
      });
      return { bookingId: booking.id, status: 'DONE', slidesUrl: result.slidesUrl, docUrl: result.docUrl, notebookUrl: result.notebookUrl };
    } catch (error) {
      if (error.quota) {
        // Not the meeting's fault: wait for the quota (the video stays at Gemini for 48 hours).
        save(booking.id, { status: 'QUOTA', error: String(error.message).slice(0, 2000), createdAt: createdAt });
        return { bookingId: booking.id, status: 'QUOTA', error: error.message };
      }
      var attempts = Number(record.attempts) + 1;
      var failed = attempts >= MAX_ATTEMPTS;
      // A failure after the video reached Gemini keeps that copy, so the retry does not send it again.
      var keepFile = phase === 'summarize' && !failed;
      save(booking.id, Object.assign(keepFile ? {} : resetUpload(), {
        status: failed ? 'FAILED' : 'ERROR', attempts: attempts, error: String(error.message).slice(0, 2000), createdAt: createdAt
      }));
      if (record.geminiFile && !keepFile) Utils.safeRun('deleteGeminiFile', function () { return deleteGeminiFile(record.geminiFile); });
      AuditLogService.log('SYSTEM', 'MEETING_SUMMARY_FAILED', 'booking', booking.id, { bookingTitle: booking.title, attempts: attempts, error: error.message });
      return { bookingId: booking.id, status: failed ? 'FAILED' : 'ERROR', error: error.message };
    }
  }

  function optedOut(booking) {
    return String(booking && booking.summaryOptOut) === 'true';
  }

  function candidates(now, done) {
    var from = since().getTime();
    return DatabaseService.listObjects('bookings').filter(function (booking) {
      var end = new Date(booking.endTime).getTime();
      var record = done[String(booking.id)];
      return booking.status === 'CONFIRMED' && booking.meetingType === 'ONLINE' && SystemAccountService.organizes(booking) &&
        (booking.meetSpaceName || booking.meetCode) &&
        new Date(booking.startTime).getTime() >= from && !optedOut(booking) &&
        end + WAIT_AFTER_END_MS <= now.getTime() && end + LOOKBACK_MS >= now.getTime() &&
        !(record && FINAL[record.status]);
    }).sort(function (a, b) { return new Date(a.endTime) - new Date(b.endTime); });
  }

  function run(bookings, done, now, started) {
    var lock = LockService.getUserLock();
    if (!lock.tryLock(10000)) return { locked: true, reason: 'another_summary_run_is_running' };
    try {
      var deadline = started + RUN_BUDGET_MS;
      lastVideoCallAt = 0;
      var results = [];
      for (var i = 0; i < bookings.length && results.length < MAX_PER_RUN; i++) {
        if (Date.now() > deadline) break;
        var booking = bookings[i];
        var outcome = step(booking, done[String(booking.id)], now, deadline);
        results.push(outcome);
        if (outcome.status === 'QUOTA') break;
      }
      return { checked: bookings.length, processed: results.length, results: results };
    } finally {
      lock.releaseLock();
    }
  }

  // Work started for a meeting that is now outside the summaries (it started before the feature
  // went live): the unfinished upload is cancelled, Gemini's copy deleted, and it is marked SKIPPED.
  function dropOutOfScope(done) {
    var from = since().getTime();
    var dropped = [];
    Object.keys(done).forEach(function (bookingId) {
      var row = done[bookingId];
      if (!row || FINAL[row.status]) return;
      var booking = DatabaseService.findByKey('bookings', 'id', bookingId);
      if (booking && new Date(booking.startTime).getTime() >= from && !optedOut(booking)) return;
      if (row.uploadUrl) {
        Utils.safeRun('cancelUpload', function () {
          return UrlFetchApp.fetch(row.uploadUrl, { method: 'post', headers: gemini({ 'X-Goog-Upload-Command': 'cancel' }), muteHttpExceptions: true }).getResponseCode();
        });
      }
      if (row.geminiFile) Utils.safeRun('deleteGeminiFile', function () { return deleteGeminiFile(row.geminiFile); });
      Utils.safeRun('clearSummaryParts', function () { return clearParts(bookingId); });
      save(bookingId, Object.assign(resetUpload(), { status: 'SKIPPED', error: optedOut(booking) ? 'ผู้จองเลือกไม่ต้องสรุปประชุมนี้' : 'ประชุมก่อนเปิดใช้ระบบสรุป — ไม่สรุป และยกเลิกการส่งวิดีโอที่ค้างอยู่' }));
      row.status = 'SKIPPED';
      dropped.push(bookingId);
    });
    if (dropped.length) AuditLogService.log('SYSTEM', 'MEETING_SUMMARY_SKIPPED', 'booking', dropped.join(','), { reason: 'before meeting_summary_since', since: since().toISOString() });
    return dropped;
  }

  // From the 15-minute trigger (after the recordings are filed).
  function processPending() {
    if (!enabled()) return { skipped: true, reason: 'feature_disabled' };
    if (!apiKey()) return { skipped: true, reason: 'missing_GEMINI_API_KEY' };
    var started = Date.now();
    var now = new Date();
    var done = rows();
    Utils.safeRun('dropOutOfScope', function () { return dropOutOfScope(done); });
    var pending = candidates(now, done);
    if (!pending.length) return { checked: 0, results: [] };
    return run(pending, done, now, started);
  }

  // Admin button: summarise (again) one meeting now, even if it was done or gave up before.
  function summarizeNow(bookingId, actor) {
    if (!apiKey()) throw new Error('ยังไม่ได้ใส่ GEMINI_API_KEY ใน Script Properties');
    var booking = DatabaseService.findByKey('bookings', 'id', bookingId);
    if (!booking) throw new Error('Booking not found');
    if (booking.meetingType !== 'ONLINE' || !(booking.meetSpaceName || booking.meetCode)) throw new Error('สรุปได้เฉพาะการประชุมออนไลน์ที่มีห้อง Google Meet');
    if (new Date(booking.endTime) > new Date()) throw new Error('การประชุมยังไม่จบ สรุปได้หลังประชุมเสร็จ');
    if (optedOut(booking)) throw new Error('ผู้จองเลือก "ไม่ต้องสรุปประชุมนี้" ไว้ ระบบจึงไม่ส่งวิดีโอนี้ให้ AI');
    var previous = rows()[String(bookingId)] || null;
    var restart = previous && FINAL[previous.status] ? Object.assign({}, previous, resetUpload(), { attempts: 0, status: '' }) : previous;
    if (restart !== previous) Utils.safeRun('clearSummaryParts', function () { return clearParts(bookingId); });
    var done = {};
    done[String(bookingId)] = restart;
    var outcome = run([booking], done, new Date(), Date.now());
    var result = outcome.results ? outcome.results[0] : outcome;
    AuditLogService.log(actor || 'ADMIN', 'MEETING_SUMMARY_REQUESTED', 'booking', bookingId, { bookingTitle: booking.title, status: result.status || '', error: result.error || '' });
    return result;
  }

  // For the booking lists: { bookingId: { status, docUrl, slidesUrl, notebookUrl } }.
  function linksByBooking() {
    var out = {};
    var all = Utils.safeRun('summaryRows', rows);
    if (!all.ok) return out;
    Object.keys(all.result).forEach(function (id) {
      var row = all.result[id];
      var done = row.status === 'DONE';
      out[id] = { status: row.status || '', docUrl: done ? row.docUrl || '' : '', slidesUrl: done ? row.slidesUrl || '' : '', notebookUrl: done ? row.notebookUrl || '' : '' };
    });
    return out;
  }

  // The summary record of one meeting (for the "ready" email).
  function recordFor(bookingId) {
    var row = rows()[String(bookingId)] || null;
    if (!row) return null;
    var summary = null;
    try {
      summary = row.summaryJson ? JSON.parse(row.summaryJson) : null;
    } catch (error) {
      summary = null;
    }
    return { status: row.status || '', final: !!FINAL[row.status], slidesUrl: row.slidesUrl || '', docUrl: row.docUrl || '', notebookUrl: row.notebookUrl || '', summary: summary };
  }

  function ready() {
    return enabled() && !!apiKey();
  }

  return {
    SCHEMA: SCHEMA,
    recordFor: recordFor,
    optedOut: optedOut,
    ready: ready,
    DEFAULT_MODEL: DEFAULT_MODEL,
    since: since,
    DEFAULT_FALLBACK_MODEL: DEFAULT_FALLBACK_MODEL,
    SEGMENT_SECONDS: SEGMENT_SECONDS,
    CHUNK_BYTES: CHUNK_BYTES,
    enabled: enabled,
    status: status,
    normalize: normalize,
    renderHtml: renderHtml,
    processPending: processPending,
    summarizeNow: summarizeNow,
    linksByBooking: linksByBooking,
    setApiKey: setApiKey
  };
})();
