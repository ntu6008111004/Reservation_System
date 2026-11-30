'use strict';
// Sample generator (not pushed to Apps Script). Runs the real meeting-summary pipeline against the fake Google of the tests with a sample
// 3-hour Thai meeting, then renders the Slides API requests it sent into an HTML preview and
// saves the summary Doc HTML. Usage: node samples/meeting-summary/make-samples.js . samples/meeting-summary

const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(process.argv[2]);
const OUT = path.resolve(process.argv[3]);
const g = require(path.join(ROOT, 'tests', 'helpers', 'gas.js'));
const MiB = 1024 * 1024;

const SUMMARY = {
  overview: 'ทีมบริหารและการตลาดทบทวนผลไตรมาส 4/2026 ของทุกสาขา ยอดคนไข้ใหม่ต่ำกว่าเป้า 12% เพราะโฆษณาออนไลน์ลดลงช่วงปลายปี ที่ประชุมตกลงเพิ่มงบโฆษณาและเปิดแพ็กเกจจัดฟันใสสำหรับนักศึกษา และให้ฝ่ายบุคคลเร่งรับทันตแพทย์เพิ่มที่สาขาใหม่ก่อนเปิดเดือนมีนาคม',
  participants: ['คุณพี่อ้อ (บริหารสำนักงาน)', 'บอส (เน็ทเวิร์ค มาร์เก็ตติ้ง)', 'อาร์ม (บุคคล)', 'เอ๋ (บัญชีค่าใช้จ่าย)', 'แวว (บัญชีรายได้)'],
  topics: [
    { name: 'ผลประกอบการไตรมาส 4', timestamp: '03:20', summary: 'รายได้รวม 4.8 ล้านบาท ต่ำกว่าเป้า 6% คนไข้ใหม่ 410 คน (เป้า 465)', direction: 'เน้นดึงคนไข้เก่ากลับมาทำต่อเนื่อง', share: 25 },
    { name: 'แผนการตลาดไตรมาส 1/2027', timestamp: '41:05', summary: 'โฆษณา Facebook/TikTok ได้ผลดีกว่า Google Ads ต้นทุนต่อคนไข้ถูกกว่า 35%', direction: 'ย้ายงบไปโซเชียล 70% และทำคอนเทนต์รีวิวคนไข้จริง', share: 30 },
    { name: 'แพ็กเกจจัดฟันใสนักศึกษา', timestamp: '1:22:40', summary: 'เสนอผ่อน 0% 10 เดือน ราคาเริ่ม 39,900 บาท', direction: 'ทดลองที่ 2 สาขาใกล้มหาวิทยาลัยก่อน', share: 20 },
    { name: 'กำลังคนสาขาใหม่', timestamp: '1:58:15', summary: 'ยังขาดทันตแพทย์ 2 คน และผู้ช่วย 3 คน', direction: 'ประกาศรับสมัครเพิ่ม และให้โบนัสแนะนำเพื่อน', share: 15 },
    { name: 'งบประมาณและการเบิกจ่าย', timestamp: '2:31:00', summary: 'ค่าวัสดุทันตกรรมเพิ่มขึ้น 8% เทียบปีก่อน', direction: 'ต่อรองซัพพลายเออร์รายใหญ่ สัญญา 1 ปี', share: 10 }
  ],
  decisions: [
    { decision: 'อนุมัติงบโฆษณาไตรมาส 1 จำนวน 180,000 บาท', detail: 'โซเชียล 70% / Google 30% เริ่ม 5 ม.ค. 2027' },
    { decision: 'เปิดแพ็กเกจจัดฟันใสนักศึกษา', detail: 'นำร่อง 2 สาขา 3 เดือน แล้วประเมินผล' },
    { decision: 'ให้โบนัสแนะนำพนักงาน 5,000 บาท/คน', detail: 'จ่ายเมื่อผ่านทดลองงาน' }
  ],
  actionItems: [
    { task: 'ทำแผนคอนเทนต์รีวิวคนไข้ 12 ชิ้น', owner: 'บอส', dueDate: '2026-12-15' },
    { task: 'ตั้งแคมเปญโฆษณา Facebook/TikTok', owner: 'บอส', dueDate: '2027-01-05' },
    { task: 'ร่างเงื่อนไขผ่อน 0% กับธนาคาร', owner: 'แวว', dueDate: '2026-12-20' },
    { task: 'ประกาศรับทันตแพทย์และผู้ช่วย', owner: 'อาร์ม', dueDate: '2026-12-05' },
    { task: 'เทียบราคาซัพพลายเออร์ 3 ราย', owner: 'เอ๋', dueDate: '2026-12-18' },
    { task: 'สรุปรายชื่อคนไข้เก่าที่ไม่ได้มา 6 เดือน', owner: 'คุณพี่อ้อ', dueDate: '2026-12-10' }
  ],
  updates: [
    { topic: 'ยอดผู้สมัครทันตแพทย์', when: '2026-12-12', detail: 'อัปเดตในกลุ่มไลน์ผู้บริหาร' },
    { topic: 'ผลแคมเปญ 2 สัปดาห์แรก', when: '2027-01-19', detail: 'ดูต้นทุนต่อคนไข้ใหม่' }
  ],
  nextMeeting: { date: '2027-01-08', agenda: ['ติดตามแคมเปญโฆษณา', 'สรุปผลสัมภาษณ์ทันตแพทย์', 'อนุมัติสัญญาซัพพลายเออร์'] },
  openQuestions: ['จะขยายแพ็กเกจนักศึกษาไปทุกสาขาเลยไหม ถ้านำร่องได้ผล', 'ควรจ้างเอเจนซีทำคอนเทนต์ หรือทำเองในทีม'],
  examples: ['คนไข้สาขาบางนากลับมาทำรากเทียมต่อหลังได้ข้อความเตือนนัด', 'คลิปรีวิวจัดฟันใสของคนไข้จริงมีคนดู 120,000 ครั้งใน 3 วัน'],
  keyNumbers: [
    { label: 'รายได้ Q4 (ล้านบาท)', value: 4.8, unit: '' },
    { label: 'เป้ารายได้ (ล้านบาท)', value: 5.1, unit: '' },
    { label: 'คนไข้ใหม่ (คน)', value: 410, unit: '' },
    { label: 'เป้าคนไข้ใหม่ (คน)', value: 465, unit: '' }
  ]
};

function response(code, body, headers) {
  const text = typeof body === 'string' ? body : JSON.stringify(body || {});
  return { getResponseCode: () => code, getContentText: () => text, getHeaders: () => headers || {}, getContent: () => Buffer.from('x') };
}

g.fresh();
const captured = { slides: null, doc: '', calls: [] };
g.meetApiOk({
  handler: (url, params) => {
    const method = String(params.method || 'get').toLowerCase();
    const headers = params.headers || {};
    if (/drive\/v3\/files\/vid-1\?fields=/.test(url)) return response(200, { id: 'vid-1', size: String(900 * MiB), mimeType: 'video/mp4' });
    if (/drive\/v3\/files\/vid-1\?alt=media/.test(url)) return response(206, '');
    if (/upload\/v1beta\/files$/.test(url)) return response(200, {}, { 'X-Goog-Upload-URL': 'https://upload.example/s' });
    if (url === 'https://upload.example/s') {
      captured.calls.push('upload ' + headers['X-Goog-Upload-Offset']);
      return /finalize/.test(headers['X-Goog-Upload-Command']) ? response(200, { file: { name: 'files/demo', uri: 'https://generativelanguage.googleapis.com/v1beta/files/demo', state: 'ACTIVE', mimeType: 'video/mp4' } }) : response(200, '');
    }
    if (/v1beta\/files\/demo$/.test(url)) return method === 'delete' ? response(200, {}) : response(200, { name: 'files/demo', uri: 'https://generativelanguage.googleapis.com/v1beta/files/demo', state: 'ACTIVE', mimeType: 'video/mp4', videoMetadata: { videoDuration: '10920s' } });
    if (/:generateContent$/.test(url)) {
      const body = JSON.parse(params.payload);
      const meta = body.contents[0].parts[0].videoMetadata;
      captured.calls.push('gemini ' + (meta ? 'video ' + meta.startOffset + '-' + meta.endOffset : 'merge (text)'));
      return response(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(SUMMARY) }] } }] });
    }
    if (/drive\/v3\/files\?supportsAllDrives=true&fields=id,webViewLink/.test(url)) return response(200, { id: 'deck-demo', webViewLink: 'https://docs.google.com/presentation/d/deck-demo/edit' });
    if (/presentations\/deck-demo$/.test(url)) return response(200, { slides: [{ objectId: 'p' }] });
    if (/presentations\/deck-demo:batchUpdate$/.test(url)) { captured.slides = JSON.parse(params.payload).requests; return response(200, {}); }
    if (/upload\/drive\/v3\/files\?uploadType=multipart/.test(url)) { captured.doc = Buffer.from(params.payload).toString('utf8'); return response(200, { id: 'doc-demo', webViewLink: 'https://docs.google.com/document/d/doc-demo/edit' }); }
    if (/conferenceRecords\?filter=/.test(url)) return response(200, { conferenceRecords: [] });
    return null;
  }
});

globalThis.MemberService.setMasterKey('Demo#123456');
const token = globalThis.routeApi('memberLogin', { email: 'tsmile.group@gmail.com', password: 'Demo#123456' }).data.token;
const booked = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({
  priority: 'HIGH', meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมผู้บริหาร: แผนการตลาดและกำลังคน ไตรมาส 1/2027',
  attendeeEmails: ['tsmile.hr@gmail.com', 'tsmile.official.manager@gmail.com'], department: 'บริหารสำนักงาน', requesterEmail: 'tsmile.group@gmail.com'
}), { memberToken: token }));
const end = Date.now() - 30 * 60000;
globalThis.DatabaseService.upsertByKey('bookings', 'id', booked.data.id, {
  id: booked.data.id, startTime: new Date(end - 3 * 3600000).toISOString(), endTime: new Date(end).toISOString(), recordingFileId: 'vid-1'
});
globalThis.SettingsService.set('meeting_summary_enabled', 'true');
globalThis.SettingsService.set('meeting_summary_since', '2026-01-01T00:00:00.000Z');
g.mock.state.scriptProperties.GEMINI_API_KEY = 'demo';

const runs = [];
for (let i = 0; i < 6; i++) {
  const r = globalThis.MeetingSummaryService.processPending();
  if (!r.results || !r.results.length) break;
  runs.push(r.results[0].status + (r.results[0].uploadedMB !== undefined ? ` (${r.results[0].uploadedMB}/${r.results[0].totalMB} MB)` : ''));
  if (r.results[0].status === 'DONE') break;
}

// ---------- render the Slides requests ----------
const S = 4 / 3; // pt → px
const rgb = (c) => c ? `rgb(${Math.round((c.red || 0) * 255)},${Math.round((c.green || 0) * 255)},${Math.round((c.blue || 0) * 255)})` : 'transparent';
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slides = [];
const objects = {};
(captured.slides || []).forEach((req) => {
  if (req.createSlide) { slides.push({ id: req.createSlide.objectId, items: [] }); return; }
  const shape = req.createShape || req.createTable;
  if (shape) {
    const p = shape.elementProperties;
    const slide = slides.find((s) => s.id === p.pageObjectId);
    const item = { kind: req.createTable ? 'table' : shape.shapeType, x: p.transform.translateX, y: p.transform.translateY, w: p.size.width.magnitude, h: p.size.height.magnitude, text: '', style: {}, cells: {}, rows: shape.rows, cols: shape.columns, widths: [] };
    slide.items.push(item);
    objects[shape.objectId] = item;
    return;
  }
  const target = (req.insertText || req.updateTextStyle || req.updateShapeProperties || req.updateParagraphStyle || req.createParagraphBullets || req.updateTableCellProperties || req.updateTableColumnProperties || {}).objectId;
  const item = objects[target];
  if (!item) return;
  if (req.insertText) {
    if (req.insertText.cellLocation) item.cells[req.insertText.cellLocation.rowIndex + ',' + req.insertText.cellLocation.columnIndex] = req.insertText.text;
    else item.text = req.insertText.text;
  }
  if (req.updateTextStyle && !req.updateTextStyle.cellLocation) {
    const st = req.updateTextStyle.style;
    item.style.size = st.fontSize.magnitude; item.style.bold = st.bold; item.style.color = rgb(st.foregroundColor.opaqueColor.rgbColor);
  }
  if (req.updateShapeProperties) item.fill = rgb(req.updateShapeProperties.shapeProperties.shapeBackgroundFill.solidFill.color.rgbColor);
  if (req.updateParagraphStyle) item.align = req.updateParagraphStyle.style.alignment;
  if (req.createParagraphBullets) item.bullets = true;
  if (req.updateTableColumnProperties) item.widths[req.updateTableColumnProperties.columnIndices[0]] = req.updateTableColumnProperties.tableColumnProperties.columnWidth.magnitude;
});

function renderItem(item) {
  const box = `left:${item.x * S}px;top:${item.y * S}px;width:${item.w * S}px;`;
  if (item.kind === 'RECTANGLE') return `<div style="position:absolute;${box}height:${item.h * S}px;background:${item.fill || '#ddd'}"></div>`;
  if (item.kind === 'TEXT_BOX') {
    const lines = item.text.split('\n').map((line) => esc(line));
    const body = item.bullets ? '<ul style="margin:0;padding-left:1.2em">' + lines.map((l) => `<li>${l}</li>`).join('') + '</ul>' : lines.join('<br>');
    return `<div style="position:absolute;${box}min-height:${item.h * S}px;font-size:${(item.style.size || 14) * S}px;font-weight:${item.style.bold ? 700 : 400};color:${item.style.color || '#222'};text-align:${item.align === 'END' ? 'right' : 'left'};line-height:1.3">${body}</div>`;
  }
  if (item.kind === 'table') {
    let html = `<table style="position:absolute;${box}border-collapse:collapse;font-size:${11 * S}px">`;
    for (let r = 0; r < item.rows; r++) {
      html += '<tr>';
      for (let c = 0; c < item.cols; c++) {
        const cell = esc(item.cells[r + ',' + c] || '');
        const width = item.widths[c] ? `width:${item.widths[c] * S}px;` : '';
        html += r === 0 ? `<th style="${width}background:#1a73e8;color:#fff;padding:6px;border:1px solid #c5d4f0;text-align:left">${cell}</th>` : `<td style="${width}padding:6px;border:1px solid #c5d4f0;vertical-align:top">${cell}</td>`;
      }
      html += '</tr>';
    }
    return html + '</table>';
  }
  return '';
}

const deckHtml = `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ตัวอย่างสไลด์สรุปประชุม</title>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#f1f3f4;--fg:#202124;--card:#fff}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#202124;--fg:#e8eaed;--card:#fff}}
:root[data-theme="dark"]{--bg:#202124;--fg:#e8eaed;--card:#fff}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font-family:Sarabun,sans-serif}
h1{font-size:20px;margin:0 0 4px} p.meta{margin:0 0 20px;opacity:.8;font-size:14px}
.wrap{max-width:960px;margin:0 auto}
.slide-frame{width:100%;aspect-ratio:16/9;margin:0 0 20px;position:relative;overflow:hidden;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.25);background:var(--card)}
.slide{position:absolute;left:0;top:0;width:960px;height:540px;transform-origin:0 0;color:#222}
.n{font-size:12px;opacity:.7;margin:-14px 0 14px}
</style></head><body><div class="wrap">
<h1>ตัวอย่างสไลด์สรุปประชุม (Google Slides แนวนอน 16:9)</h1>
<p class="meta">เรนเดอร์จากคำสั่ง Slides API ที่ระบบส่งออกจริง · ประชุมสมมติยาว 3 ชม. 2 นาที แบ่งส่ง Gemini 2 ช่วง แล้วรวมสรุป · ใน Google Slides จริงฟอนต์และระยะอาจต่างเล็กน้อย</p>
${slides.map((slide, index) => `<div class="slide-frame"><div class="slide">${slide.items.map(renderItem).join('')}</div></div><div class="n">สไลด์ ${index + 1} / ${slides.length}</div>`).join('\n')}
</div>
<script>
function fit(){document.querySelectorAll('.slide-frame').forEach(function(f){f.firstChild.style.transform='scale('+(f.clientWidth/960)+')';});}
window.addEventListener('resize',fit);fit();
// "#3" shows slide 3 alone at 960x540 (for screenshots)
var only = Number(location.hash.slice(1));
if (only) {
  document.querySelector('h1').remove(); document.querySelector('p.meta').remove();
  document.querySelectorAll('.n').forEach(function (el) { el.remove(); });
  document.querySelectorAll('.slide-frame').forEach(function (frame, index) { if (index !== only - 1) frame.remove(); });
  document.body.style.padding = '0'; document.body.style.background = '#fff';
  var frame = document.querySelector('.slide-frame'); frame.style.margin = '0'; frame.style.borderRadius = '0'; frame.style.boxShadow = 'none';
  document.querySelector('.wrap').style.maxWidth = '960px';
  fit();
}
</script></body></html>`;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'sample-summary-slides.html'), deckHtml);
const docHtml = captured.doc.slice(captured.doc.indexOf('<html>'), captured.doc.lastIndexOf('</html>') + 7)
  .replace('<head><meta charset="utf-8"></head>', '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ตัวอย่างเอกสารสรุปประชุม</title><style>body{max-width:900px;margin:0 auto;padding:24px 16px;background:#fff;color:#222}table{max-width:100%}</style></head>');
fs.writeFileSync(path.join(OUT, 'sample-summary-doc.html'), docHtml);
const row = g.rows('meeting_summaries')[0];
console.log(JSON.stringify({ runs, calls: captured.calls.filter((c) => c.startsWith('gemini')), uploads: captured.calls.filter((c) => c.startsWith('upload')).length, slides: slides.length, requests: (captured.slides || []).length, status: row.status, sourceKind: row.sourceKind, model: row.model }, null, 2));
