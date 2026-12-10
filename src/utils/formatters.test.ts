import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBytes, formatDuration, formatPercent, translateUpdaterPhase } from './formatters';

test('formatBytes formats byte sizes in pt-BR units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1,0 KB');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2,5 MB');
  assert.equal(formatBytes(null), 'N/D');
});

test('formatPercent clamps cleanly between 0 and 100', () => {
  assert.equal(formatPercent(50, 100), 50);
  assert.equal(formatPercent(120, 100), 100);
  assert.equal(formatPercent(0, 0), 0);
});

test('formatDuration and translateUpdaterPhase return expected labels', () => {
  assert.equal(formatDuration(3660), '1h 1m');
  assert.equal(formatDuration(90000), '1d 1h 0m');
  assert.equal(translateUpdaterPhase('rolled_back'), 'Rollback automático executado');
});
