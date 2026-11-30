import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("一个镜片读出更亮但有干扰，另一片仍制约同源启动。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.ok(records.events[3].view[0]>records.events[2].view[0]);
  assert.ok(records.events[3].flare[0]>records.modes.demo.flareMax);
  assert.notEqual(records.events[4].fit,records.events[5].fit);
});
