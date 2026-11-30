"""Fill overview-template.html with the sample email and print it to a landscape PDF (+ PNG per page).
Run from the project root:  python -I docs/update-2026-11-30/build-overview.py
"""
import html, json, os, re, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CHROME = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
NAME = 'ภาพรวมระบบสรุปประชุม-30พย2569'

mail = json.load(open(os.path.join(ROOT, 'samples', 'meeting-summary', 'sample-ready-email.json'), encoding='utf-8'))
body = mail['htmlBody']
# the sample's Drive/Docs links are placeholders; show them as links without targets
body = re.sub(r'href="[^"]*"', 'href="#"', body)
page = open(os.path.join(HERE, 'overview-template.html'), encoding='utf-8').read()
page = page.replace('{{EMAIL_SUBJECT}}', html.escape(mail['subject'])) \
           .replace('{{EMAIL_TO}}', html.escape(mail['to'].replace(',', ', '))) \
           .replace('{{EMAIL_HTML}}', body)
out_html = os.path.join(HERE, 'overview.html')
open(out_html, 'w', encoding='utf-8').write(page)

# Chrome writes reliably to an ASCII path; copy into place afterwards.
tmp = os.path.join(tempfile.gettempdir(), 'overview-print.pdf')
if os.path.exists(tmp):
    os.remove(tmp)
subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--virtual-time-budget=15000',
                '--print-to-pdf=' + tmp, 'file:///' + out_html.replace('\\', '/')], capture_output=True, timeout=120)
pdf = os.path.join(HERE, NAME + '.pdf')
shutil.copyfile(tmp, pdf)

import fitz
doc = fitz.open(pdf)
print('pages', doc.page_count, [len(p.get_text()) for p in doc])
for i, p in enumerate(doc):
    p.get_pixmap(dpi=150).save(os.path.join(HERE, '%s-หน้า%d.png' % (NAME, i + 1)))
