import assert from 'node:assert/strict';
import { test } from 'node:test';
import { truncate } from '../src/text.js';

test('returns text that fits unchanged', () => {
  assert.equal(truncate('Blue mug', 8), 'Blue mug');
});

test('cuts long text and ends it with an ellipsis', () => {
  assert.equal(truncate('Blue mug', 6), 'Blue …');
  assert.equal(truncate('Blue mug', 6).length, 6);
});

test('refuses a max below 1', () => {
  assert.throws(() => truncate('Blue mug', 0), RangeError);
});
