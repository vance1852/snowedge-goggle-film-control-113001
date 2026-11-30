import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("晚到鞋内读数早于开门和移动，存在独立的合格观测。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.ok(records.events[4].at<records.events[2].at && records.events[4].received>records.events[3].at);
  assert.notEqual(records.events[4].fit,records.events[3].fit);
});
