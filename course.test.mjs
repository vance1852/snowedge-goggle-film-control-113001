import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  judgeOptic,
  provableScope,
  clearReadings,
  clearAt,
  defogPlan,
  defogState,
  currentFitAt,
  pairClear,
  rejectedReasons,
  scopeOf,
} from './lib/optics.mjs';
import { planLesson, retrospective, explainIncrease, evidenceAt } from './lib/course.mjs';
import { powerAt, alternatePlan, coldStartPlan, tryIncrease } from './lib/power.mjs';

async function fixture() {
  return JSON.parse(await readFile('fixtures/records.json', 'utf8'));
}

function withOptic(records, record) {
  return { ...records, events: [...records.events, record] };
}

test('亮度上升但伴随亮斑时不能算看清', async () => {
  const records = await fixture();
  // R 在 2–5 的读数 view=6/7（比 L 更亮），但 flare 2/3 超过 demo 的 flareMax=1。
  const r = records.events.find(event => event.device === 'R' && event.kind === 'optic' && event.span[0] === 2);
  const verdict = judgeOptic(r, records.modes.demo, scopeOf(records));
  assert.equal(verdict.subject, false);
  assert.deepEqual(verdict.reasons, ['flare']);
  assert.ok(clearReadings(records, 'R', records.modes.demo).every(reading => reading.start !== 2));
});

test('探头刚换量程的读数即使变亮也不算清晰', async () => {
  const records = await fixture();
  const record = { device: 'L', kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [8, 8], flare: [0, 0], rangeChanged: true };
  const verdict = judgeOptic(record, records.modes.demo, scopeOf(records));
  assert.deepEqual(verdict.reasons, ['range']);
});

test('水膜尚未散去时不能因为 view 暂时升高而判清', async () => {
  const records = await fixture();
  const record = { device: 'L', kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [8, 8], flare: [0, 0], wet: true };
  const verdict = judgeOptic(record, records.modes.demo, scopeOf(records));
  assert.equal(verdict.subject, false);
  assert.ok(verdict.reasons.includes('wet'));
});

test('同一次冷凝导致两片一起变亮时，只算相关变化，不算双侧分别实清', async () => {
  const records = await fixture();
  const base = { kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [8, 8], flare: [0, 0], incident: 'condensate-7' };
  const course = {
    ...records,
    events: [
      { device: 'L', kind: 'replace', at: 5, fit: 1 },
      { ...base, device: 'L' },
      { ...base, device: 'R' },
    ],
    later: [],
  };
  const pair = pairClear(course, course.modes.demo, scopeOf(course));
  assert.equal(pair.intervals.length, 0);
  assert.ok(pair.correlated.length > 0);
  assert.equal(pair.correlatedOnly, true);
  const scope = provableScope(course, 'demo', [0, 12]);
  assert.equal(scope.intervals.length, 0);
  assert.ok(scope.notes.some(note => note.includes('同一次冷凝')));
});

test('不同冷凝事件的两片读数可以构成双侧分别实清', async () => {
  const records = await fixture();
  const base = { kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [8, 8], flare: [0, 0] };
  const course = {
    ...records,
    events: [
      { ...base, device: 'L', incident: 'left-1' },
      { ...base, device: 'R', incident: 'right-2' },
    ],
    later: [],
  };
  const pair = pairClear(course, course.modes.demo, scopeOf(course));
  assert.deepEqual(pair.intervals.map(item => [item.start, item.end]), [[3, 6]]);
});

test('两片都清晰才适用于双侧动作演示；单片清晰只够室内坐席提示', async () => {
  const records = await fixture();
  const course = {
    ...records,
    events: [
      { device: 'L', kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [6, 6], flare: [0, 0], incident: 'l' },
      { device: 'R', kind: 'optic', fit: 1, span: [3, 6], angles: [0, 1], view: [6, 6], flare: [2, 2], incident: 'r' },
    ],
    later: [],
  };
  const demo = provableScope(course, 'demo', [3, 6]);
  const desk = provableScope(course, 'desk', [3, 6]);
  assert.equal(demo.eyes, 2);
  assert.equal(demo.intervals.length, 0);
  assert.equal(demo.partialOnly, true);
  assert.ok(demo.notes.some(note => note.includes('只可供室内坐席看提示')));
  assert.ok(desk.intervals.length > 0);
});

test('判定范围明确写出角度与图样频段，角度不全的读数不算覆盖', async () => {
  const records = await fixture();
  const course = {
    ...records,
    events: [{ device: 'L', kind: 'optic', fit: 1, span: [3, 6], angles: [0], view: [7], flare: [0], pattern: '0/1' }],
    later: [],
  };
  const verdict = judgeOptic(course.events[0], course.modes.demo, scopeOf(course));
  assert.equal(verdict.covered, false);
  assert.equal(verdict.subject, false);
  assert.ok(verdict.reasons.includes('missing') || verdict.limited.includes(1));
  assert.match(provableScope(course, 'demo', [0, 12]).notes.join(' '), /角度 0\/1/);
});

test('换镜片后迟到的旧清晰读数不能给新镜片继续计时', async () => {
  const records = await fixture();
  const course = {
    ...records,
    events: [
      { device: 'R', kind: 'optic', fit: 1, span: [4, 5], angles: [0, 1], view: [6, 6], flare: [0, 0], received: 6 },
      { device: 'R', kind: 'replace', at: 5, fit: 2 },
    ],
    later: [],
  };
  const readings = clearReadings(course, 'R', course.modes.desk);
  assert.equal(readings.length, 0);
  const after = retrospective(course);
  assert.equal(after.discarded.length, 1);
  assert.match(after.discarded[0].reason, /迟到/);
});

test('迟到读数在到达前不进入当时的判定', async () => {
  const records = await fixture();
  const course = {
    ...records,
    events: [{ device: 'L', kind: 'optic', fit: 1, span: [4, 9], angles: [0, 1], view: [6, 6], flare: [0, 0], received: 10 }],
    later: [],
  };
  const before = clearAt(course, 9, 'demo');
  const after = clearAt(course, 10, 'demo');
  assert.equal(before.per.L.length, 0);
  assert.equal(after.per.L.length, 1);
});

test('只有亮度上升而没有当前完整清晰读数时，不能关除雾', async () => {
  const records = await fixture();
  // 3 时刻 L 有一条 missing 的读数：亮但不清。4 时刻仍在加热。
  const trap = withOptic(records, { device: 'L', kind: 'optic', fit: 1, span: [2, 3], angles: [0, 1], view: [9, 9], flare: [4, 4] });
  const state = defogState(trap, 'L', 4, 'demo');
  assert.equal(state.keepHeating, true);
  assert.match(state.reason, /反光|水膜|量程|清晰/);
});

test('两片都持续通电会触发低温保护时，除雾建议给出交替或暂停', async () => {
  const records = await fixture();
  // 把运行电流调到预算 5 之上一片 3 一片 3。
  const course = {
    ...records,
    films: { L: { startup: 4, run: 3 }, R: { startup: 4, run: 3 } },
    events: [],
    later: [],
  };
  const plan = defogPlan(course, 5, 'demo');
  assert.equal(plan.keepHeating, true);
  assert.equal(plan.bothHeatExceeds, true);
  assert.match(plan.advice, /交替供电|暂停/);
});

test('冷启动压降按两片 startup 叠加计算', async () => {
  const records = await fixture();
  const plan = coldStartPlan(records, ['L', 'R']);
  assert.equal(plan.total, 8);
  assert.equal(plan.allowed, false);
  // 如果错误地按一片 startup + 一片 run 会得到 6，恰好等于 limit，掩盖超限。
  assert.ok(plan.total > records.power.limit);
});

test('共用电源时另一片仍保留指令会挡住加功率，并说明原因', async () => {
  const records = await fixture();
  const trace = explainIncrease(records, 'R', 5);
  assert.equal(trace.allowed, false);
  assert.equal(trace.blockedBy, 'L');
  assert.equal(trace.other.commanded, true);
  assert.match(trace.why, /左片|共用电源/);
});

test('允许暂停一片后交替供电完成预热', async () => {
  const records = await fixture();
  const plan = alternatePlan(records, ['L', 'R']);
  assert.equal(plan.ok, true);
  assert.ok(plan.steps.some(step => step.action === 'start' && step.start === 'L'));
  assert.ok(plan.steps.some(step => step.action === 'start' && step.start === 'R'));
  // 每一步的峰值都不超过预算。
  for (const step of plan.steps) assert.ok(step.total <= records.power.limit - records.power.reserve);
});

test('终端回传的实际供电可覆盖旧 drive 读数，并标为不陈旧', async () => {
  const records = await fixture();
  const terminal = [{ device: 'R', span: [7, 8], current: [1, 1], fit: 2 }];
  const power = powerAt(records, 7, terminal);
  assert.equal(power.per.R.source, 'terminal');
  assert.equal(power.per.R.stale, false);
  assert.equal(power.per.R.current, 1);
});

test('课程剩余时间不足时，复测方案不声称可行', async () => {
  const records = await fixture();
  const course = { ...records, lesson: { ...records.lesson, at: 10, end: 12 } };
  const plan = planLesson(course, { at: 10 });
  assert.equal(plan.fitsRemaining, false);
  assert.equal(plan.options.find(option => option.kind === 'wait-recheck').viable, false);
});

test('硬件回读不足时给出仍能保证的显示模式', async () => {
  const records = await fixture();
  const plan = planLesson(records, { at: 12 });
  assert.equal(plan.display.guaranteed, false);
  const degrade = plan.options.find(option => option.kind === 'degrade-display');
  assert.equal(degrade.viable, true);
  assert.equal(degrade.mode, 'desk');
});

test('换一个合成镜型和课程配置仍能走同一路径办理', async () => {
  const records = await fixture();
  const alternateCourse = {
    ...records,
    films: { L: { startup: 3, run: 1 }, R: { startup: 2, run: 1 } },
    power: { limit: 4, reserve: 1 },
    lesson: { at: 2, end: 8, angles: [0], requested: 'desk' },
    events: [
      { device: 'L', kind: 'optic', fit: 1, span: [2, 5], angles: [0], view: [6], flare: [0], incident: 'a' },
      { device: 'R', kind: 'optic', fit: 1, span: [2, 5], angles: [0], view: [6], flare: [0], incident: 'b' },
    ],
    later: [],
  };
  const plan = planLesson(alternateCourse, { at: 5 });
  assert.equal(plan.mode, 'desk');
  assert.equal(plan.status.L.clear, true);
  assert.equal(plan.status.R.clear, true);
  const after = retrospective(alternateCourse);
  assert.ok(after.modes.desk.intervals.length > 0);
});

test('事后追查能定位到哪片、以及另一片为何还不能加功率', async () => {
  const records = await fixture();
  const after = retrospective(records);
  const rStep = after.audit.find(entry => entry.action === 'increase' && entry.device === 'R');
  assert.equal(rStep.blockedBy, 'L');
  assert.ok(after.audit.some(entry => entry.action === 'fit-change' && entry.device === 'R' && entry.toFit === 2));
  assert.equal(currentFitAt(records, 'R', 6), 2);
});

test('已验证的图样清晰范围只覆盖课程点名的角度和频段', async () => {
  const records = await fixture();
  const scope = provableScope(records, 'demo');
  assert.deepEqual(scope.scope, { angles: [0, 1], pattern: '0/1' });
  assert.ok(scope.intervals.length > 0);
  assert.ok(scope.rejected.some(item => item.brightButUnclear));
  assert.ok(scope.notes.some(note => note.includes('频段')));
});
