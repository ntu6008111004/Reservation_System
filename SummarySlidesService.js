// The meeting summary as a landscape Google Slides deck (16:9) in the meeting folder: title,
// overview, topics with their direction, a time-per-topic chart, decisions, action items with a
// per-owner chart, follow-ups and the next meeting, open questions/examples and key numbers.
// Charts are drawn with the deck's own shapes, so nothing outside Google Slides is needed.
// Uses the Slides REST API, which accepts the Drive scope the system already has.
var SummarySlidesService = (function () {
  var SLIDES_URL = 'https://slides.googleapis.com/v1/presentations/';
  var DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
  var W = 720;
  var H = 405;
  var FONT = 'Sarabun';
  var COLORS = {
    brand: { red: 0.10, green: 0.45, blue: 0.91 },
    dark: { red: 0.13, green: 0.13, blue: 0.13 },
    muted: { red: 0.40, green: 0.40, blue: 0.40 },
    light: { red: 0.91, green: 0.94, blue: 0.99 },
    white: { red: 1, green: 1, blue: 1 },
    bars: [
      { red: 0.10, green: 0.45, blue: 0.91 },
      { red: 0.20, green: 0.66, blue: 0.33 },
      { red: 0.98, green: 0.74, blue: 0.02 },
      { red: 0.92, green: 0.26, blue: 0.21 },
      { red: 0.55, green: 0.34, blue: 0.79 },
      { red: 0.00, green: 0.67, blue: 0.76 }
    ]
  };
  var ROWS_PER_TABLE = 6;
  var BARS_PER_CHART = 8;

  function auth() {
    return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  }

  function api(url, method, payload) {
    var response = UrlFetchApp.fetch(url, {
      method: method,
      contentType: 'application/json',
      headers: auth(),
      muteHttpExceptions: true,
      payload: payload ? JSON.stringify(payload) : undefined
    });
    var code = response.getResponseCode();
    if (code < 200 || code >= 300) throw new Error('Slides/Drive API ' + code + ': ' + String(response.getContentText()).slice(0, 500));
    var body = response.getContentText();
    return body ? JSON.parse(body) : {};
  }

  function clip(value, max) {
    var text = String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  // 50000 → "50,000", 4.75 → "4.75"
  function formatNumber(value) {
    var number = Number(value);
    if (!isFinite(number)) return String(value);
    var parts = String(Math.round(number * 100) / 100).split('.');
    return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (parts[1] ? '.' + parts[1] : '');
  }

  function chunks(items, size) {
    var out = [];
    for (var i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  // ----- request builders (sizes in points; the page is 720 × 405 pt) -----

  function Deck() {
    this.requests = [];
    this.seq = 0;
    this.slideCount = 0;
  }

  Deck.prototype.id = function (prefix) {
    this.seq += 1;
    return prefix + '_' + this.seq;
  };

  Deck.prototype.box = function (pageId, x, y, w, h) {
    return {
      pageObjectId: pageId,
      size: { width: { magnitude: w, unit: 'PT' }, height: { magnitude: h, unit: 'PT' } },
      transform: { scaleX: 1, scaleY: 1, translateX: x, translateY: y, unit: 'PT' }
    };
  };

  Deck.prototype.slide = function () {
    var id = this.id('slide');
    this.requests.push({ createSlide: { objectId: id, insertionIndex: this.slideCount, slideLayoutReference: { predefinedLayout: 'BLANK' } } });
    this.slideCount += 1;
    return id;
  };

  Deck.prototype.rect = function (pageId, x, y, w, h, color) {
    var id = this.id('rect');
    this.requests.push({ createShape: { objectId: id, shapeType: 'RECTANGLE', elementProperties: this.box(pageId, x, y, w, h) } });
    this.requests.push({
      updateShapeProperties: {
        objectId: id,
        shapeProperties: { shapeBackgroundFill: { solidFill: { color: { rgbColor: color } } }, outline: { propertyState: 'NOT_RENDERED' } },
        fields: 'shapeBackgroundFill.solidFill.color,outline.propertyState'
      }
    });
    return id;
  };

  Deck.prototype.text = function (pageId, x, y, w, h, value, style) {
    var content = String(value || '').trim();
    if (!content) return null;
    var s = style || {};
    var id = this.id('text');
    this.requests.push({ createShape: { objectId: id, shapeType: 'TEXT_BOX', elementProperties: this.box(pageId, x, y, w, h) } });
    this.requests.push({ insertText: { objectId: id, text: content } });
    this.requests.push({
      updateTextStyle: {
        objectId: id,
        style: {
          fontFamily: FONT,
          fontSize: { magnitude: s.size || 14, unit: 'PT' },
          bold: !!s.bold,
          foregroundColor: { opaqueColor: { rgbColor: s.color || COLORS.dark } }
        },
        textRange: { type: 'ALL' },
        fields: 'fontFamily,fontSize,bold,foregroundColor'
      }
    });
    if (s.align) this.requests.push({ updateParagraphStyle: { objectId: id, textRange: { type: 'ALL' }, style: { alignment: s.align }, fields: 'alignment' } });
    return id;
  };

  Deck.prototype.bullets = function (pageId, x, y, w, h, items, size) {
    var id = this.text(pageId, x, y, w, h, items.join('\n'), { size: size || 14 });
    if (id) this.requests.push({ createParagraphBullets: { objectId: id, textRange: { type: 'ALL' }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } });
    return id;
  };

  Deck.prototype.table = function (pageId, x, y, w, headers, rows, widths) {
    var id = this.id('table');
    var all = [headers].concat(rows);
    this.requests.push({ createTable: { objectId: id, rows: all.length, columns: headers.length, elementProperties: this.box(pageId, x, y, w, 30 * all.length) } });
    var self = this;
    all.forEach(function (row, r) {
      row.forEach(function (cell, c) {
        var value = clip(cell, r === 0 ? 40 : 160) || '-';
        self.requests.push({ insertText: { objectId: id, cellLocation: { rowIndex: r, columnIndex: c }, text: value } });
        self.requests.push({
          updateTextStyle: {
            objectId: id,
            cellLocation: { rowIndex: r, columnIndex: c },
            style: { fontFamily: FONT, fontSize: { magnitude: r === 0 ? 12 : 11, unit: 'PT' }, bold: r === 0, foregroundColor: { opaqueColor: { rgbColor: r === 0 ? COLORS.white : COLORS.dark } } },
            textRange: { type: 'ALL' },
            fields: 'fontFamily,fontSize,bold,foregroundColor'
          }
        });
      });
    });
    this.requests.push({
      updateTableCellProperties: {
        objectId: id,
        tableRange: { location: { rowIndex: 0, columnIndex: 0 }, rowSpan: 1, columnSpan: headers.length },
        tableCellProperties: { tableCellBackgroundFill: { solidFill: { color: { rgbColor: COLORS.brand } } } },
        fields: 'tableCellBackgroundFill.solidFill.color'
      }
    });
    (widths || []).forEach(function (width, index) {
      self.requests.push({
        updateTableColumnProperties: {
          objectId: id,
          columnIndices: [index],
          tableColumnProperties: { columnWidth: { magnitude: width, unit: 'PT' } },
          fields: 'columnWidth'
        }
      });
    });
    return id;
  };

  // A horizontal bar chart: label | bar | value.
  Deck.prototype.barChart = function (pageId, x, y, w, h, rows, suffix) {
    var data = rows.slice(0, BARS_PER_CHART);
    if (!data.length) return;
    var max = data.reduce(function (top, row) { return Math.max(top, Math.abs(row.value)); }, 0) || 1;
    var rowHeight = Math.min(34, h / data.length);
    var labelWidth = w * 0.32;
    var barMax = w * 0.52;
    var self = this;
    data.forEach(function (row, index) {
      var top = y + index * rowHeight;
      self.text(pageId, x, top, labelWidth - 6, rowHeight, clip(row.label, 40), { size: 11, align: 'END' });
      var length = Math.max(4, Math.round(Math.abs(row.value) * barMax / max));
      self.rect(pageId, x + labelWidth, top + rowHeight * 0.2, length, rowHeight * 0.6, COLORS.bars[index % COLORS.bars.length]);
      self.text(pageId, x + labelWidth + length + 6, top, w - labelWidth - length - 6, rowHeight, formatNumber(row.value) + (suffix || row.unit || ''), { size: 11, bold: true });
    });
  };

  // Big-number cards: numbers in different units are never drawn against one scale.
  Deck.prototype.statTiles = function (pageId, x, y, w, items) {
    var data = items.slice(0, 6);
    var cols = Math.min(3, data.length);
    var gap = 16;
    var tileW = (w - gap * (cols - 1)) / cols;
    var tileH = data.length > 3 ? 120 : 150;
    var self = this;
    data.forEach(function (item, index) {
      var left = x + (index % cols) * (tileW + gap);
      var top = y + Math.floor(index / cols) * (tileH + gap);
      self.rect(pageId, left, top, tileW, tileH, COLORS.light);
      self.rect(pageId, left, top, 6, tileH, COLORS.bars[index % COLORS.bars.length]);
      self.text(pageId, left + 18, top + 16, tileW - 30, 50, formatNumber(item.value) + (item.unit ? ' ' + item.unit : ''), { size: 28, bold: true, color: COLORS.brand });
      self.text(pageId, left + 18, top + tileH - 52, tileW - 30, 40, clip(item.label, 60), { size: 12, color: COLORS.muted });
    });
  };

  Deck.prototype.header = function (pageId, title, subtitle) {
    this.rect(pageId, 0, 0, W, 6, COLORS.brand);
    this.text(pageId, 30, 18, W - 60, 36, title, { size: 22, bold: true, color: COLORS.brand });
    if (subtitle) this.text(pageId, 30, 52, W - 60, 22, subtitle, { size: 11, color: COLORS.muted });
  };

  // ----- the deck -----

  function bangkok(value, pattern) {
    var date = new Date(value);
    return isNaN(date.getTime()) ? '' : Utilities.formatDate(date, 'Asia/Bangkok', pattern || 'dd/MM/yyyy HH:mm');
  }

  function build(booking, s, footer) {
    var deck = new Deck();
    var when = bangkok(booking.startTime) + ' - ' + bangkok(booking.endTime, 'HH:mm') + ' น.';
    var subtitle = clip(booking.title, 80) + ' · ' + when;

    // 1. title
    var cover = deck.slide();
    deck.rect(cover, 0, 0, W, H, COLORS.light);
    deck.rect(cover, 0, 0, 14, H, COLORS.brand);
    deck.text(cover, 50, 110, W - 100, 30, 'สรุปการประชุม', { size: 18, color: COLORS.brand, bold: true });
    deck.text(cover, 50, 140, W - 100, 90, clip(booking.title, 120), { size: 30, bold: true });
    deck.text(cover, 50, 240, W - 100, 80, [
      'วันเวลา: ' + when,
      'ผู้จัด: ' + clip(booking.requesterName, 60) + ' · ' + DepartmentService.label(booking.department),
      s.participants.length ? 'ผู้เข้าร่วม: ' + clip(s.participants.join(', '), 160) : ''
    ].filter(Boolean).join('\n'), { size: 13, color: COLORS.muted });
    deck.text(cover, 50, 352, W - 100, 40, footer, { size: 9, color: COLORS.muted });

    // 2. overview + main decisions
    var overview = deck.slide();
    deck.header(overview, 'ภาพรวม', subtitle);
    deck.text(overview, 30, 85, W - 60, 110, clip(s.overview || '-', 600), { size: 15 });
    if (s.decisions.length) {
      deck.text(overview, 30, 200, W - 60, 24, 'ข้อสรุปหลัก', { size: 15, bold: true, color: COLORS.brand });
      deck.bullets(overview, 30, 226, W - 60, 160, s.decisions.slice(0, 5).map(function (item) { return clip(item.decision, 120); }), 13);
    }

    // 3. topics and direction
    chunks(s.topics, ROWS_PER_TABLE).forEach(function (part, index, all) {
      var page = deck.slide();
      deck.header(page, 'หัวข้อที่คุย และแนวทาง' + (all.length > 1 ? ' (' + (index + 1) + '/' + all.length + ')' : ''), subtitle);
      deck.table(page, 30, 82, W - 60, ['หัวข้อ', 'สาระสำคัญ', 'แนวทาง / ทิศทาง'],
        part.map(function (topic) { return [topic.name + (topic.timestamp ? ' (' + topic.timestamp + ')' : ''), topic.summary, topic.direction]; }), [150, 300, 210]);
    });

    // 4. time per topic
    var shares = s.topics.filter(function (topic) { return topic.share > 0; }).map(function (topic) { return { label: topic.name, value: topic.share }; });
    if (shares.length) {
      var timePage = deck.slide();
      deck.header(timePage, 'เวลาที่ใช้คุยแต่ละหัวข้อ', 'สัดส่วนโดยประมาณจากการประชุม (%)');
      deck.barChart(timePage, 30, 90, W - 60, H - 120, shares, '%');
    }

    // 5. decisions
    chunks(s.decisions, ROWS_PER_TABLE).forEach(function (part, index, all) {
      var page = deck.slide();
      deck.header(page, 'ข้อสรุปที่ได้' + (all.length > 1 ? ' (' + (index + 1) + '/' + all.length + ')' : ''), subtitle);
      deck.table(page, 30, 82, W - 60, ['ข้อสรุป', 'รายละเอียด / เหตุผล'], part.map(function (item) { return [item.decision, item.detail]; }), [260, 400]);
    });

    // 6. action items + per-owner chart
    chunks(s.actionItems, ROWS_PER_TABLE).forEach(function (part, index, all) {
      var page = deck.slide();
      deck.header(page, 'งานที่ต้องทำต่อ' + (all.length > 1 ? ' (' + (index + 1) + '/' + all.length + ')' : ''), subtitle);
      deck.table(page, 30, 82, W - 60, ['งาน', 'ผู้รับผิดชอบ', 'กำหนด'], part.map(function (item) { return [item.task, item.owner, item.dueDate]; }), [380, 170, 110]);
    });
    if (s.actionItems.length > 1) {
      var counts = {};
      s.actionItems.forEach(function (item) { var owner = item.owner || 'ยังไม่ระบุ'; counts[owner] = (counts[owner] || 0) + 1; });
      var owners = Object.keys(counts).map(function (owner) { return { label: owner, value: counts[owner] }; }).sort(function (a, b) { return b.value - a.value; });
      var ownerPage = deck.slide();
      deck.header(ownerPage, 'จำนวนงานต่อผู้รับผิดชอบ', subtitle);
      deck.barChart(ownerPage, 30, 90, W - 60, H - 120, owners, ' งาน');
    }

    // 7. follow-ups + next meeting
    if (s.updates.length || s.nextMeeting.date || s.nextMeeting.agenda.length) {
      var next = deck.slide();
      deck.header(next, 'นัดอัปเดต และประชุมครั้งต่อไป', subtitle);
      if (s.updates.length) {
        deck.table(next, 30, 82, 400, ['เรื่องที่จะอัปเดต', 'เมื่อไร'], s.updates.slice(0, ROWS_PER_TABLE).map(function (item) { return [item.topic + (item.detail ? ' — ' + item.detail : ''), item.when]; }), [280, 120]);
      }
      var nextX = s.updates.length ? 450 : 30;
      var nextW = s.updates.length ? W - 480 : W - 60;
      deck.rect(next, nextX, 82, nextW, H - 110, COLORS.light);
      deck.text(next, nextX + 12, 90, nextW - 24, 24, 'ประชุมครั้งต่อไป', { size: 15, bold: true, color: COLORS.brand });
      deck.text(next, nextX + 12, 116, nextW - 24, 24, 'วันที่: ' + (s.nextMeeting.date || 'ยังไม่ได้นัด'), { size: 13, bold: true });
      if (s.nextMeeting.agenda.length) deck.bullets(next, nextX + 12, 144, nextW - 24, H - 180, s.nextMeeting.agenda.slice(0, 6).map(function (item) { return clip(item, 90); }), 12);
    }

    // 8. open questions + examples
    if (s.openQuestions.length || s.examples.length) {
      var open = deck.slide();
      deck.header(open, 'คำถามทิ้งท้าย และตัวอย่างที่ยกมา', subtitle);
      var half = s.examples.length && s.openQuestions.length;
      if (s.openQuestions.length) {
        deck.text(open, 30, 82, half ? 320 : W - 60, 24, 'คำถาม / เรื่องที่ยังค้าง', { size: 14, bold: true, color: COLORS.brand });
        deck.bullets(open, 30, 108, half ? 320 : W - 60, H - 130, s.openQuestions.slice(0, 7).map(function (item) { return clip(item, 110); }), 12);
      }
      if (s.examples.length) {
        var ex = half ? 370 : 30;
        deck.text(open, ex, 82, half ? 320 : W - 60, 24, 'ตัวอย่างที่ยกมาในที่ประชุม', { size: 14, bold: true, color: COLORS.brand });
        deck.bullets(open, ex, 108, half ? 320 : W - 60, H - 130, s.examples.slice(0, 7).map(function (item) { return clip(item, 110); }), 12);
      }
    }

    // 9. key numbers
    if (s.keyNumbers.length) {
      var numbers = deck.slide();
      deck.header(numbers, 'ตัวเลขสำคัญที่พูดถึง', subtitle);
      deck.statTiles(numbers, 30, 92, W - 60, s.keyNumbers);
    }

    return deck;
  }

  // Creates the deck in the folder and returns { id, url }.
  function create(name, folderId, booking, summary, footer) {
    var file = api(DRIVE_FILES_URL + '?supportsAllDrives=true&fields=id,webViewLink', 'post', {
      name: name,
      mimeType: 'application/vnd.google-apps.presentation',
      parents: [folderId]
    });
    var presentation = api(SLIDES_URL + encodeURIComponent(file.id), 'get');
    var deck = build(booking, summary, footer);
    // The new deck starts with one empty slide: remove it after the real slides are added.
    var starting = (presentation.slides || []).map(function (slide) { return { deleteObject: { objectId: slide.objectId } }; });
    api(SLIDES_URL + encodeURIComponent(file.id) + ':batchUpdate', 'post', { requests: deck.requests.concat(starting) });
    return { id: file.id, url: file.webViewLink || 'https://docs.google.com/presentation/d/' + file.id + '/edit', slides: deck.slideCount };
  }

  return {
    build: build,
    create: create
  };
})();
