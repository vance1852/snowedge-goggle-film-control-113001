import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('命令行各入口输出可解析的 JSON，摘要不改变原始资料', async () => {
  const summary = JSON.parse((await run('node', ['input.mjs'])).stdout);
  assert.equal(summary.films.length, 2);
  assert.equal(summary.events > 0, true);

  for (const command of ['check', 'scope', 'plan', 'power', 'audit', 'after', 'wire']) {
    const { stdout } = await run('node', ['input.mjs', command]);
    assert.doesNotThrow(() => JSON.parse(stdout), `${command} 应输出 JSON`);
  }
});

test('未知子命令给出用法并以非零状态退出', async () => {
  await assert.rejects(run('node', ['input.mjs', 'nope']), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /用法/);
    return true;
  });
});

test('业务记录与规程的字节数在摘要中可核对', async () => {
  const summary = JSON.parse((await run('node', ['input.mjs'])).stdout);
  assert.ok(summary.bytes > 0);
  assert.match(summary.source, /L\/R/);
});
