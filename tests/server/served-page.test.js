'use strict';

// Apps Script strips "//" comments when it serves the page. A regex literal containing "//" after
// "&&" was cut in half (Invalid regular expression: missing /) and the whole page stopped working
// (30 Nov 2026). The page script must still compile after that stripping.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { check } = require('../helpers/apps-script-strip');

test('the page script still compiles after Apps Script strips "//" comments', () => {
  assert.deepEqual(check(path.join(__dirname, '..', '..', 'Client.html')), ['OK']);
});
