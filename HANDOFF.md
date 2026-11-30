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
- commit `888d936` บน branch `v2.5.1-import` (ยังไม่ push GitHub / ยังไม่ merge dev)
- push โค้ดขึ้นโปรเจกต์จริง `1nNH_gax…` แล้ว (safe_push, ยืนยันก่อนว่าบน Google = V2.5.1 ทุกไฟล์) + สร้าง **version 17**
- เว็บจริง (deployment `AKfycbzKZ…`) ยังใช้ **version 16** — รอผู้ใช้ทำ 4 ขั้นด้านล่าง
- ทริกเกอร์ (Auto-end, จัดไฟล์บันทึก) ใช้โค้ดใหม่แล้ว (ทริกเกอร์รัน HEAD) ฟีเจอร์สรุปยังปิดอยู่

## 4. ขั้นต่อไป (ผู้ใช้ทำ — ผมทำแทนไม่ได้: กรอก API key / deploy ในนาม info@dentcos.com)
1. เปิด Slides API: https://console.cloud.google.com/apis/library/slides.googleapis.com?project=reservation-system-511004
2. Deploy version 17 (ล็อกอิน info@dentcos.com): Apps Script → Deploy → Manage deployments → ✏️ → Version 17 → Deploy (URL เดิม)
   ย้อนกลับ: เลือก Version 16
3. สร้าง key ที่ https://aistudio.google.com/apikey → "สร้างในโปรเจกต์ใหม่" (ให้เป็น free tier)
4. เว็บจองห้อง → แท็บผู้ดูแล → ตั้งค่าฟีเจอร์ → วาง key → "ตรวจและบันทึกคีย์" → ติ๊ก "สรุปประชุมอัตโนมัติจากวิดีโอ" → บันทึก
5. ตรวจหลัง deploy: POST {"action":"health"} → ต้องได้ runningAs info@dentcos.com; POST {"action":"adminMeetingSummaryStatus"} → ต้องได้ "Admin session token is required" (v16 จะได้ Unknown API action)
6. `tools/qa-check.js` ในเครื่องเป็นเวอร์ชันเก่า (ไม่มากับ zip)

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
