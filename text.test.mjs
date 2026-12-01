import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeUtf8, hexToBytes, parseWireChunks, toMicrometres, toUint32 } from './lib/text.mjs';
import { readWire } from './input.mjs';

test('回环分片按到达顺序拼接后解析，分片边界没有消息含义', async () => {
  const sessions = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const records = parseWireChunks(sessions[0]);
  assert.deepEqual(records.map(entry => entry.record.kind), ['cmd', 'drive', 'optic']);
  // 同一份字节即使被切在任意位置，只要拼接后一致，结果就一致。
  const hex = sessions[0].join('');
  const split = [hex.slice(0, 3), hex.slice(3, 201), hex.slice(201)];
  assert.deepEqual(parseWireChunks(split), records);
});

test('分片边界上的半字节不能各自补齐，应按整体判断', async () => {
  const sessions = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
  const hex = sessions[0].join('');
  const bad = [hex.slice(0, 17), hex.slice(17)];
  // 17 是奇数，但拼回去仍是偶数：整体有效。
  assert.deepEqual(parseWireChunks(bad), parseWireChunks([hex]));
  assert.throws(() => parseWireChunks(bad.slice(0, 1)), /不成对/);
});

test('换取资料目录后仍能解码两段回环报文', async () => {
  const wire = await readWire();
  assert.equal(wire.length, 2);
  assert.deepEqual(wire[1].sessions, ['R', 'L']);
  assert.equal(wire[1].records.at(-1).kind, 'drive');
});

test('非法 UTF-8 会被拒绝，而不是悄悄替换字符', () => {
  assert.throws(() => decodeUtf8(Buffer.from([0x7b, 0xff, 0x7d])), /UTF-8/);
  assert.equal(decodeUtf8(Buffer.from([0xef, 0xbb, 0xbf, 0x61])), 'a');
});

test('十六进制只接受拼接后的合法输入，并保留大小写等价性', () => {
  assert.deepEqual([...hexToBytes('7B')], [0x7b]);
  assert.deepEqual([...hexToBytes('7b')], [0x7b]);
  assert.throws(() => hexToBytes('7'), /不成对/);
  assert.throws(() => hexToBytes('7g'), /非十六进制/);
});

test('界面尺寸换成整数微米，偏移量拒绝负数与越界', () => {
  assert.equal(toMicrometres(0.0000015), 2);
  assert.equal(toUint32(0), 0);
  assert.throws(() => toUint32(-1), /非负/);
  assert.throws(() => toUint32(2 ** 32), /32 位/);
});

test('最后一行没有换行说明报文被截断，不能当成完整报文', () => {
  const hex = Buffer.from('{"channel":"events"}\n{"channel":"events"}', 'utf8').toString('hex');
  assert.throws(() => parseWireChunks([hex]), /截断/);
});
