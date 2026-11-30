# HANDOFF — ระบบจองห้องประชุม (V2.5.1 → V2.7.0: แก้บัค + สรุปประชุมจากวิดีโอ + อีเมลแจ้ง)

## 1. เป้าหมายงาน
- นำโค้ด `Reservation_System-V2.5.1-20261130.zip` เข้า repo ไล่หาบัคที่ทำให้ข้อมูลเสียหาย/ช้า แล้วแก้
- สรุปประชุมออนไลน์จากวิดีโอ (Meet สรุปภาษาไทยไม่ได้) เป็นสไลด์แนวนอนมีกราฟ + เอกสาร ใช้ Gemini **ฟรีเท่านั้น** (ผู้ใช้ไม่ยอมเสียเงิน)
- สรุปเฉพาะประชุมที่เริ่มหลังเปิดใช้ (30 พ.ย. 2026 11:40 น.) — ประชุมเก่า (มีสัมภาษณ์งาน) ไม่สรุป
- อีเมลแจ้งครั้งเดียวต่อประชุม ถึงผู้จอง + ผู้ร่วมจัด เมื่อวิดีโอ + สรุปพร้อม

## 2. ทำเสร็จแล้ว (ใช้งานจริงแล้ว)
- โค้ด: branch `v2.5.1-import` (ยังไม่ push GitHub / ยังไม่ merge `dev`)
- โปรเจกต์จริง `1nNH_gax…` deployment `AKfycbzKZ…` = **version 22 (V2.8.0)** รันในนาม info@dentcos.com ✅ (มีช่อง "ไม่ต้องสรุปประชุมนี้ด้วย AI" ในฟอร์มจอง, คอลัมน์ bookings.summaryOptOut)
- Cloud project `reservation-system-511004`: เปิด Slides API แล้ว; info@dentcos.com เปิด 2SV แล้ว
- Gemini key (AI Studio ของ info, "Default Gemini Project" ไม่มี billing) ใส่ผ่านหน้าแอดมินแล้ว: รุ่นหลัก gemini-3.6-flash, สำรอง gemini-3.5-flash-lite
- สิทธิ์ส่งอีเมล (script.send_mail) — info กด Allow แล้ว 11:54 น.; ทริกเกอร์ทุกตัวรันเสร็จสมบูรณ์หลังจากนั้น
- settings: meeting_summary_enabled=TRUE, meeting_summary_since=2026-11-30T04:40:00Z (ค่าเริ่มต้นในโค้ด), meeting_ready_email_enabled=true
- วิดีโอสัมภาษณ์ (booking 459a6498…) ที่รอบ 11:44 ส่งไปบางส่วนก่อนมีตัวกรอง → ยกเลิกการอัปโหลดแล้ว สถานะ SKIPPED (11:59 น.)
- เทสต์ 114/114 (`npm install` แล้ว `node --test "tests/**/*.test.js"`)

## 3. กำลังทำค้าง
- ไม่มี — รอประชุมออนไลน์จริงครั้งแรกหลังเปิดใช้ เพื่อดูผลสรุป + อีเมลจริง

## 4. ขั้นต่อไป
1. หลังประชุมออนไลน์ครั้งถัดไปจบ ~15–60 นาที: ตรวจชีต `meeting_summaries` (status DONE, slidesUrl, docUrl) และ `meeting_notifications` (kind FULL)
2. ถ้าสถานะ QUOTA บ่อย → ดูโควต้าที่ AI Studio → Usage
3. (ทำแล้ว) ช่อง "ไม่ต้องสรุปประชุมนี้ด้วย AI" — ประชุมที่ติ๊กไม่ถูกส่งให้ Gemini แต่ยังได้อีเมลลิงก์วิดีโอ
4. merge `v2.5.1-import` → `dev` และ push GitHub เมื่อผู้ใช้อนุญาต
5. `tools/qa-check.js` ในเครื่องเป็นเวอร์ชันเก่า (ไม่มากับ zip)

## 5. กฎ/ความชอบของลูกค้า + วิธีทำงานกับระบบนี้
- คุยภาษาไทยเสมอ; Gemini ฟรีเท่านั้น ห้ามเปิด billing
- ห้ามจองย้อนหลัง (เกิน 15 นาที) — กฎเจ้าของ 25 พ.ย. 2026
- push: `python -I tools/safe_push.py 1nNH_gaxdCyPkdCzIUAOokOkQ61g3FZvxNL9iOAtPosJLMe2g3KBLl4a_` (clasp ล็อกอิน tsmile.it.official) — ทริกเกอร์ใช้ HEAD ทันที
- web app ต้อง deploy ในนาม **info@dentcos.com** (Chrome: script.google.com/u/1/…) → Manage deployments → ✏️ → เลือก version → Deploy; ย้อนกลับ = เลือก version 16
- เพิ่ม OAuth scope = info ต้องรันฟังก์ชันใน editor แล้วกด Allow (ทริกเกอร์หยุดระหว่างนั้น)
- **Apps Script ตัด `//` comment ตอนส่งหน้าเว็บ** และไม่รู้จัก regex หลัง `&&` → ห้ามมี `//` ใน regex literal ของ Client.html (ใช้ `[/][/]`); มีเทสต์ `tests/server/served-page.test.js`
- ตรวจหน้าเว็บที่ Google ส่งจริง: `curl -sL <exec url>` → ถอด `goog.script.init("…")` → `userHtml` → คอมไพล์ `<script>`
- Chrome ที่ล็อกอินหลายบัญชีเปิดเว็บ Apps Script ไม่ได้ ("ไม่สามารถเปิดไฟล์ได้") → ใช้ Incognito
- ห้ามกรอก API key/รหัสผ่านแทนผู้ใช้ ผู้ใช้ส่งรหัส production มาในแชท — ไม่ใช้ ไม่บันทึก แนะนำให้เปลี่ยน

## 6. Updated
2026-11-30 12:05 — Claude Opus 5.5 (Claude Code desktop)
