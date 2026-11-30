// Emulates the "// comment" stripping Apps Script applies to served pages, as observed on
// 30 Nov 2026: strings (' " `) are respected; a "/" starts a regex literal after ( , = : [ ! | ? { } ;
// or after "return"/"typeof", but NOT after "&&" (there the "//" inside the regex was cut).
const fs = require('fs');
const vm = require('vm');

const REGEX_AFTER = new Set(['(', ',', '=', ':', '[', '!', '|', '?', '{', '}', ';']);

function strip(code) {
  let out = '';
  let quote = null;
  let inRegex = false;
  let inClass = false;
  let prev = '';
  let word = '';
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      out += c;
      if (c === '\\') { out += code[++i] || ''; continue; }
      if (c === quote) { quote = null; prev = c; }
      continue;
    }
    if (inRegex) {
      out += c;
      if (c === '\\') { out += code[++i] || ''; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { inRegex = false; prev = 'x'; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue; }
    if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      i = code.indexOf('*/', i + 2) + 1;
      continue;
    }
    if (c === '/' && (REGEX_AFTER.has(prev) || word === 'return' || word === 'typeof')) {
      inRegex = true;
      inClass = false;
      out += c;
      continue;
    }
    out += c;
    if (/\s/.test(c)) continue;
    word = /[A-Za-z_$]/.test(c) ? (/[A-Za-z_$]/.test(prev) ? word + c : c) : '';
    prev = c;
  }
  return out;
}

function check(file) {
  const html = fs.readFileSync(file, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  return scripts.map((script) => {
    const stripped = strip(script);
    try {
      new vm.Script(stripped);
      return 'OK';
    } catch (e) {
      const line = Number((String(e.stack).match(/evalmachine\.<anonymous>:(\d+)/) || [])[1]);
      return 'ERROR ' + e.message + ' line ' + line + ' | ' + (stripped.split('\n')[line - 1] || '').trim().slice(0, 100);
    }
  });
}

module.exports = { strip, check };
if (require.main === module) console.log(check(process.argv[2]));
