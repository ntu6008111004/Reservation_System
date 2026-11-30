'use strict';
// Sample "ready" email made by the real MeetingReadyMailService (fake Google, sample summary).
// Usage: node samples/meeting-summary/make-email-sample.js . samples/meeting-summary
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(process.argv[2]);
const OUT = path.resolve(process.argv[3]);
const g = require(path.join(ROOT, 'tests', 'helpers', 'gas.js'));

const SUMMARY = {
  overview: 'ทีมบริหารและการตลาดทบทวนผลไตรมาส 4 ยอดคนไข้ใหม่ต่ำกว่าเป้า 12% ตกลงเพิ่มงบโฆษณาโซเชียลและเปิดแพ็กเกจจัดฟันใสนักศึกษา',
  topics: [{ name: 'ผลประกอบการไตรมาส 4', summary: '', share: 40 }, { name: 'แผนการตลาด', summary: '', share: 60 }],
  decisions: [{ decision: 'อนุมัติงบโฆษณาไตรมาส 1 จำนวน 180,000 บาท' }, { decision: 'นำร่องแพ็กเกจจัดฟันใสนักศึกษา 2 สาขา' }],
  actionItems: [
    { task: 'ทำแผนคอนเทนต์รีวิวคนไข้ 12 ชิ้น', owner: 'บอส', dueDate: '2026-12-15' },
    { task: 'ประกาศรับทันตแพทย์และผู้ช่วย', owner: 'อาร์ม', dueDate: '2026-12-05' },
    { task: 'เทียบราคาซัพพลายเออร์ 3 ราย', owner: 'เอ๋', dueDate: '2026-12-18' }
  ],
  openQuestions: [],
  nextMeeting: { date: '2027-01-08', agenda: ['ติดตามแคมเปญโฆษณา', 'สรุปผลสัมภาษณ์ทันตแพทย์'] }
};

g.fresh();
globalThis.MemberService.setMasterKey('Demo#123456');
const token = globalThis.routeApi('memberLogin', { email: 'tsmile.group@gmail.com', password: 'Demo#123456' }).data.token;
const booked = globalThis.routeApi('createBooking', Object.assign(g.bookingInput({
  priority: 'HIGH', meetingType: 'ONLINE', roomId: 'ONLINE', title: 'ประชุมผู้บริหาร: แผนการตลาดไตรมาส 1/2027',
  requesterEmail: 'tsmile.group@gmail.com', attendeeEmails: ['tsmile.hr@gmail.com', 'tsmile.official.manager@gmail.com']
}), { memberToken: token }));
const id = booked.data.id;
const end = new Date('2026-12-01T06:00:00.000Z');
globalThis.DatabaseService.upsertByKey('bookings', 'id', id, {
  id, startTime: new Date(end - 2 * 3600000).toISOString(), endTime: end.toISOString(),
  recordingFileId: '1AbCdEfGhIjKlMnOp', recordingFolderId: '1FoLdErIdXyZ', recordingSyncedAt: end.toISOString()
});
globalThis.SettingsService.set('meeting_summary_enabled', 'true');
globalThis.SettingsService.set('meeting_summary_since', '2026-11-01T00:00:00.000Z');
g.mock.state.scriptProperties.GEMINI_API_KEY = 'demo';
globalThis.DatabaseService.upsertByKey('meeting_summaries', 'bookingId', id, {
  bookingId: id, status: 'DONE',
  slidesUrl: 'https://docs.google.com/presentation/d/1SlIdEs/edit', docUrl: 'https://docs.google.com/document/d/1DoC/edit',
  summaryJson: JSON.stringify(SUMMARY)
});
// pretend "now" is just after the meeting so it is inside the 7-day window
const realNow = Date.now;
Date.now = () => end.getTime() + 3600000;
const RealDate = Date;
global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [realNow.call(RealDate) && end.getTime() + 3600000])); } static now() { return end.getTime() + 3600000; } };
g.mock.state.calls = [];
globalThis.MeetingReadyMailService.processPending();
global.Date = RealDate;
const mail = g.mock.state.calls.filter((c) => c.name === 'MailApp.sendEmail').map((c) => c.args[0])[0];
if (!mail) throw new Error('no email produced');
fs.writeFileSync(path.join(OUT, 'sample-ready-email.json'), JSON.stringify({ to: mail.to, subject: mail.subject, htmlBody: mail.htmlBody }, null, 2));
console.log(mail.subject, '->', mail.to);
