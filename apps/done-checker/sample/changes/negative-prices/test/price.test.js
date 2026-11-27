import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPrice } from '../src/price.js';

test('formats whole dollars with two decimals', () => {
  assert.equal(formatPrice(1200), '$12.00');
});

test('formats cents', () => {
  assert.equal(formatPrice(1250), '$12.50');
  assert.equal(formatPrice(5), '$0.05');
});

test('puts the minus sign before the dollar sign', () => {
  assert.equal(formatPrice(-1250), '-$12.50');
});

test('refuses fractions of a cent', () => {
  assert.throws(() => formatPrice(12.5), TypeError);
});
