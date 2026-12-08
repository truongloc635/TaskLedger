import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '../src/canonicalJson.js';

test('sắp khóa theo bảng chữ cái, không khoảng trắng', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});
test('object lồng nhau cũng được sắp khóa', () => {
  assert.equal(
    canonicalJson({ z: { y: 1, x: [3, { d: 1, c: 2 }] }, a: null }),
    '{"a":null,"z":{"x":[3,{"c":2,"d":1}],"y":1}}',
  );
});
test('mảng giữ nguyên thứ tự', () => {
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]');
});
test('chữ tiếng Việt có dấu giữ nguyên UTF-8', () => {
  assert.equal(canonicalJson({ t: 'Tuyệt mật' }), '{"t":"Tuyệt mật"}');
});
test('số và null', () => {
  assert.equal(canonicalJson({ n: 1.5, m: -0, o: null }), '{"m":0,"n":1.5,"o":null}');
});
test('khóa có ký tự đặc biệt được escape đúng', () => {
  assert.equal(canonicalJson({ 'a"b': 1, 'a\\b': 2 }), '{"a\\"b":1,"a\\\\b":2}');
});
test('bỏ khóa undefined, từ chối NaN', () => {
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.throws(() => canonicalJson({ a: NaN }));
});
