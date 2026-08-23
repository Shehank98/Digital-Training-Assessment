'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { generateHiddenCode } = require('../src/services/hidden');
const { isValidEmail, normalizeEmail, cleanString } = require('../src/services/validation');

test('generateHiddenCode encodes the correct option as the first character', () => {
  for (const label of ['A', 'B', 'C', 'D']) {
    for (let i = 0; i < 20; i += 1) {
      const code = generateHiddenCode(label);
      assert.strictEqual(code[0], label, `code ${code} should start with ${label}`);
      assert.match(code, /^[A-D]\d-[A-Z0-9]{2}$/, `code ${code} should match the expected format`);
    }
  }
});

test('generateHiddenCode is non-deterministic (padding differs)', () => {
  const codes = new Set(Array.from({ length: 50 }, () => generateHiddenCode('A')));
  assert.ok(codes.size > 1, 'expected varied padding across generated codes');
});

test('isValidEmail accepts valid and rejects invalid addresses', () => {
  assert.ok(isValidEmail('john@example.com'));
  assert.ok(isValidEmail('a.b+c@sub.domain.co'));
  assert.ok(!isValidEmail('not-an-email'));
  assert.ok(!isValidEmail('missing@domain'));
  assert.ok(!isValidEmail(''));
  assert.ok(!isValidEmail(null));
});

test('normalizeEmail trims and lowercases', () => {
  assert.strictEqual(normalizeEmail('  John@Example.COM '), 'john@example.com');
  assert.strictEqual(normalizeEmail(undefined), '');
});

test('cleanString trims, caps length, and returns null for empty', () => {
  assert.strictEqual(cleanString('  hi  '), 'hi');
  assert.strictEqual(cleanString('   '), null);
  assert.strictEqual(cleanString(undefined), null);
  assert.strictEqual(cleanString('abcdef', 3), 'abc');
});
