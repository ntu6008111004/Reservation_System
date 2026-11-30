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
- โค้ดอยู่บน branch `v2.5.1-import` (commit ล่าสุด: accept new Gemini key format) ยังไม่ push GitHub / ยังไม่ merge dev
- โปรเจกต์จริง `1nNH_gax…` deployment `AKfycbzKZ…` ใช้ **version 20 (V2.6.3)** — ตรวจแล้ว: runningAs info@dentcos.com, สคริปต์หน้าเว็บคอมไพล์ผ่าน, กดแท็บได้ ✅
- เหตุการณ์ 30 พ.ย.: version 17-19 หน้าเว็บกดไม่ได้ (Apps Script ตัด `//` ใน regex หลัง `&&` บรรทัด `/^https?:\/\//i` ที่มีมาตั้งแต่ V2.5.1) → แก้เป็น `[/][/]` + เทสต์ `tests/server/served-page.test.js` จำลองการตัดของ Google
- ตรวจหน้าเว็บที่ Google ส่งจริง: ดึงด้วย curl แล้วถอด `goog.script.init(...)` → `userHtml` → คอมไพล์ <script>
- เปิด Slides API ใน `reservation-system-511004` แล้ว (Drive API เปิดอยู่แล้ว); info@dentcos.com เปิด 2SV แล้ว (Cloud console บังคับตั้งแต่ 2 พ.ย. 2026)
- สร้าง Gemini API key "Reservation System - meeting summary" ใน AI Studio ของ info@dentcos.com (Default Gemini Project, ไม่มี billing = free tier)
- เหลือ: ผู้ใช้วาง key ในหน้าแอดมิน + เปิดสวิตช์ (Claude กรอก key/รหัสผ่านแทนไม่ได้)

## 4. ขั้นต่อไป
1. ผู้ใช้: เปิดเว็บใน **หน้าต่าง Incognito** (Chrome ที่ล็อกอินหลายบัญชีจะขึ้น "ไม่สามารถเปิดไฟล์ได้" — ปัญหาของ Apps Script ไม่ใช่โค้ด)
   → แท็บผู้ดูแล → ล็อกอิน → ตั้งค่าฟีเจอร์ → วาง key (AI Studio → API Keys → Copy key) → "ตรวจและบันทึกคีย์" → ติ๊ก "สรุปประชุมอัตโนมัติจากวิดีโอ" → บันทึก
2. ทดสอบกับประชุมจริงที่มีวิดีโอ: รายการจอง → "สรุปประชุมจากวิดีโอ"
3. ย้อนกลับเว็บ: Manage deployments → เลือก version 16 (V2.5.1)
4. `tools/qa-check.js` ในเครื่องเป็นเวอร์ชันเก่า (ไม่มากับ zip)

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
