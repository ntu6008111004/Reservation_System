# HANDOFF — ระบบจองห้องประชุม (V2.5.1 → ตรวจบัค + ฟีเจอร์สรุปประชุมจากวิดีโอ)

## 1. เป้าหมายงาน
- นำโค้ดล่าสุด `Reservation_System-V2.5.1-20261130.zip` เข้า repo แล้วไล่หาบัคที่ทำให้ข้อมูลเสียหาย/ระบบช้า แล้วแก้
- เพิ่มฟีเจอร์: ประชุมเสร็จ + วิดีโอถูกจัดเก็บแล้ว → สรุปเนื้อหา (หัวข้อ แนวทาง ข้อสรุป อัปเดต/วันที่ คำถามทิ้งท้าย ประชุมครั้งต่อไป)
  พร้อมกราฟ เป็นสไลด์แนวนอน/เอกสาร ทั้งหมดอยู่ใน Google — ผู้ใช้แจ้งว่า Meet สรุปได้แค่อังกฤษ ไทยไม่มี จึงใช้ "วิดีโอ" เป็นต้นทาง

## 2. ทำเสร็จแล้ว (branch `v2.5.1-import`, ยังไม่ commit)
- นำเข้า V2.5.1: `*.gs` เดิม → `*.js` (รูปแบบ clasp pull), เพิ่ม ContactService, package.json, tests/
- `.claspignore` กัน tests/, node_modules/, tools/ ไม่ให้ push ขึ้น Apps Script
- แก้บัค server + Client (รายละเอียดใน `DAILY_2026-11-30.md`)
- ฟีเจอร์ใหม่: `MeetingSummaryService.js` (Drive video → Gemini Files API แบบ resumable หลายรอบ → สรุป JSON),
  `SummarySlidesService.js` (Google Slides แนวนอน + กราฟวาดด้วย shape), `NotebookLmService.js` (เสริม, ปิดไว้),
  ชีตใหม่ `meeting_summaries`, ปุ่ม/ลิงก์ในหน้าเว็บ, คู่มือ `MEETING_SUMMARY_SETUP.md`
- ผู้ใช้เลือก **Gemini API free tier** (≤10 ประชุม/วัน, ≤8 ชม./วัน, ยาวสุด ~3 ชม.): แบ่งช่วง 90 นาที + รวมสรุป,
  เว้น 65 วินาทีระหว่างช่วง, สลับไป Flash-Lite เมื่อโควต้าหมด, สถานะ QUOTA รอเอง; ตัวอย่างผลลัพธ์ใน `samples/meeting-summary/`
- เทสต์ 100/100 ผ่าน: `node --test "tests/**/*.test.js"` (ต้อง `npm install` ก่อน)

## 3. กำลังทำค้าง
- ไม่มีงานค้างในเครื่อง รอผู้ใช้ตรวจและอนุมัติ commit

## 4. ขั้นต่อไป
1. ผู้ใช้ตรวจ → commit บน branch `v2.5.1-import` → merge เข้า `dev`
2. เจ้าของระบบ: `clasp push` + deploy ด้วยบัญชีระบบ info@dentcos.com
3. ตั้งค่าฟีเจอร์สรุปตาม `MEETING_SUMMARY_SETUP.md` (GEMINI_API_KEY, เปิด Slides/Drive API, เปิด toggle ในหน้าแอดมิน)
4. ทดสอบกับประชุมจริง 1 ครั้ง (ยังไม่เคยรันกับ Google จริง — ทดสอบแค่กับ mock)
5. `tools/qa-check.js` ในเครื่องเป็นเวอร์ชันเก่า (ไม่มากับ zip) ไม่ผ่านกับ Index.html ของ V2.5.1 ตั้งแต่ก่อนแก้ — ขอเวอร์ชันใหม่จากผู้ส่ง zip

## 5. กฎ/ความชอบของลูกค้า
- คุยภาษาไทยเสมอ
- ห้ามจองย้อนหลัง (เกิน 15 นาที) — กฎเจ้าของ 25 พ.ย. 2026
- ระบบจริงรันด้วยบัญชี Workspace info@dentcos.com; ห้ามเพิ่ม OAuth scope โดยไม่บอก (ทริกเกอร์หยุดจนกว่าจะ authorize ใหม่)
  — ฟีเจอร์สรุปไม่ต้องเพิ่ม scope (ใช้ drive scope เดิม + API key ของ Gemini)
- transcript/Gemini notes ของ Meet ไม่รองรับภาษาไทย → สรุปจากวิดีโอเท่านั้น (ข้อความของ Meet ใช้เป็นข้อมูลเสริม)
- ใช้ฟรี (Gemini free tier) — ผู้ใช้อนุญาตให้ตัดสินใจเองได้ (30 พ.ย. 2026)
- ผู้ใช้ส่งรหัสผ่าน production มาในแชท — ไม่ใช้ ไม่บันทึก แนะนำให้เปลี่ยนรหัส

## 6. Updated
2026-11-30 — Claude Opus 5.5 (Claude Code desktop)
