import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../src/slug.js';

test('lowercases and joins words with hyphens', () => {
  assert.equal(slugify('Blue Mug, Large'), 'blue-mug-large');
});

test('drops accents and leading or trailing punctuation', () => {
  assert.equal(slugify('  Café Crème!  '), 'cafe-creme');
});

test('cuts the slug to maxLength', () => {
  assert.equal(slugify('Blue Mug, Large', { maxLength: 8 }), 'blue-mug');
});

test('never ends a cut slug with a hyphen', () => {
  assert.equal(slugify('Blue Mug, Large', { maxLength: 9 }), 'blue-mug');
});

test('leaves a short slug alone', () => {
  assert.equal(slugify('Mug', { maxLength: 20 }), 'mug');
});
