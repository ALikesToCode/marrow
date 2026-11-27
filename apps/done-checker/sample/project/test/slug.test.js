import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../src/slug.js';

test('lowercases and joins words with hyphens', () => {
  assert.equal(slugify('Blue Mug, Large'), 'blue-mug-large');
});

test('drops accents and leading or trailing punctuation', () => {
  assert.equal(slugify('  Café Crème!  '), 'cafe-creme');
});
