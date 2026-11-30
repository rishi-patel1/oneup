import assert from 'node:assert/strict';
import test from 'node:test';
import { getKeyboardNumber } from './keyboard-input';

const key = (digit: string, shiftKey = false, code = `Digit${digit}`) => ({ key: digit, shiftKey, code });

test('number keys include 9 and map 0 to 10 only on a 10 by 10 board', () => {
  for (let digit = 1; digit <= 9; digit++) assert.equal(getKeyboardNumber(key(String(digit)), 10), digit);
  assert.equal(getKeyboardNumber(key('9'), 9), 9);
  assert.equal(getKeyboardNumber(key('0'), 10), 10);
  for (const size of [5, 6, 7, 8, 9]) assert.equal(getKeyboardNumber(key('0'), size), null);
  assert.equal(getKeyboardNumber(key('9'), 8), null);
});

test('Shift number symbols and numpad codes still select the intended note including 10', () => {
  assert.equal(getKeyboardNumber({ key: ')', code: 'Digit0', shiftKey: true }, 10), 10);
  assert.equal(getKeyboardNumber({ key: '(', code: 'Digit9', shiftKey: true }, 9), 9);
  assert.equal(getKeyboardNumber({ key: 'Insert', code: 'Numpad0', shiftKey: true }, 10), 10);
  assert.equal(getKeyboardNumber(key('0', false, 'Numpad0'), 10), 10);
  assert.equal(getKeyboardNumber({ key: ')', code: 'Digit0', shiftKey: true }, 9), null);
});

test('non-number keys and unsupported board sizes do not become entries', () => {
  for (const event of [key('10'), key('ArrowDown'), key('Delete'), key('a'), key('Shift'), { key: ')', code: 'Digit0', shiftKey: false }]) {
    assert.equal(getKeyboardNumber(event, 10), null);
  }
  for (const size of [NaN, 0, 9.5, 11]) assert.equal(getKeyboardNumber(key('0'), size), null);
});
