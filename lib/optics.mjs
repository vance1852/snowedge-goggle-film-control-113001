// 图样清晰判定。
//
// 核心：view 只是有效透射亮度。镜面反光、探头刚换量程、水膜尚未散去都可能让 view 反而升高，
// 所以“变亮”绝不能单独当作“看清”。一条读数要同时满足：
//   1. view ≥ viewMin，且 flare ≤ flareMax；
//   2. 没有量程切换、水膜未散等会伪造亮度的条件；
//   3. 覆盖课程要求的角度与图样频段；
//   4. 连续观测长度达到 spanMin；
//   5. 读数到达时仍属于当前这一代镜片（迟到旧读不能续命新镜片）。
// 另外，同一次冷凝会同时推动两片的提醒；这类相关读数不能当作“双侧分别实清”。

import { allRecords, completionOf, endOf, mergeIntervals, startOf } from './records.mjs';
import { patternKey } from './text.mjs';

export const NAMES = { L: '左片', R: '右片' };
const DEVICES = ['L', 'R'];

export function validateCourse(course) {
  const problems = [];
  if (!course || typeof course !== 'object') return ['课程配置必须是对象'];
  if (!course.power) problems.push('缺少 power');
  if (!course.films) problems.push('缺少 films');
  if (!course.modes) problems.push('缺少 modes');
  if (!Array.isArray(course.events)) problems.push('缺少 events');
  for (const [name, mode] of Object.entries(course.modes ?? {})) {
    for (const key of ['eyes', 'viewMin', 'flareMax', 'spanMin']) {
      if (!Number.isFinite(mode[key])) problems.push(`模式 ${name} 缺少 ${key}`);
    }
    if (Number.isFinite(mode.eyes) && (mode.eyes < 1 || mode.eyes > 2)) problems.push(`模式 ${name} 的 eyes 只能是 1 或 2`);
  }
  for (const [name, film] of Object.entries(course.films ?? {})) {
    for (const key of ['startup', 'run']) {
      if (!Number.isFinite(film[key])) problems.push(`镜片 ${name} 缺少 ${key}`);
    }
  }
  if (course.lesson) {
    if (!course.modes?.[course.lesson.requested]) problems.push('课程要求的模式不存在');
    const [a, b] = lessonSpan(course);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) problems.push('课程剩余时间无效');
  }
  return problems;
}

export function lessonSpan(course) {
  return course.lesson?.span ?? [course.lesson?.at, course.lesson?.end];
}

/** 课程点名的角度与频段；只有这些范围内的读数才算数。 */
export function scopeOf(course) {
  const lesson = course.lesson ?? {};
  return {
    angles: lesson.angles ?? course.angles ?? [0, 1],
    pattern: patternKey(lesson.pattern ?? course.pattern ?? '0/1'),
  };
}

/** 同一次冷凝造成的相关读数共用一个事件键。 */
export function incidentKey(record) {
  if (record.incident != null) return `incident:${record.incident}`;
  const cause = record.cause ?? record.trigger;
  if (cause === 'condensate' || cause === 'dew' || cause === 'wet') {
    return `${cause}@${startOf(record)}`;
  }
  return null;
}

/**
 * 逐角度判定一条 optic 读数。reason 用于把“亮”与“清”分开：
 *   dim      亮度不足
 *   flare    镜面反光/亮斑超过上限
 *   range    探头刚换量程，读数不可比
 *   wet      水膜尚未散去
 *   scope    角度不在课程点名范围内
 *   missing  缺少该角度的数据
 *   subject  该角度可证清晰
 */
export function judgeOptic(record, mode, scope = scopeOf({})) {
  if (record.kind !== 'optic') throw new Error('judgeOptic 只接受 optic 记录');
  const angles = record.angles ?? scope.angles;
  const view = record.view ?? [];
  const flare = record.flare ?? [];
  const rangeChanged = record.rangeChanged === true || (record.range && record.range.from !== record.range.to);
  const wet = record.wet === true || record.condensate === true || record.filmWet === true;
  const perAngle = angles.map((angle, index) => {
    if (!scope.angles.includes(angle)) return { angle, subject: false, reason: 'scope' };
    if (view[index] == null || flare[index] == null) return { angle, subject: false, reason: 'missing' };
    if (wet) return { angle, subject: false, reason: 'wet' };
    if (rangeChanged) return { angle, subject: false, reason: 'range' };
    if (flare[index] > mode.flareMax) return { angle, subject: false, reason: 'flare' };
    if (view[index] < mode.viewMin) return { angle, subject: false, reason: 'dim' };
    return { angle, subject: true, reason: 'subject' };
  });
  const measured = angles.filter(angle => scope.angles.includes(angle));
  const covered = scope.angles.every(angle => measured.includes(angle));
  return {
    perAngle,
    // 覆盖不全时，即使每个被观测角度都清晰，也不能算这条读数整体清晰。
    subject: perAngle.length > 0 && perAngle.every(entry => entry.subject) && covered,
    partial: perAngle.some(entry => entry.subject) && perAngle.some(entry => !entry.subject),
    limited: perAngle.filter(entry => !entry.subject).map(entry => entry.angle),
    reasons: covered ? [...new Set(perAngle.map(entry => entry.reason))] : [...new Set([...perAngle.map(entry => entry.reason), 'missing'])],
    covered,
    angles: measured,
    length: endOf(record) - startOf(record),
    availableAt: completionOf(record),
  };
}

/** 某时刻生效的镜片代数。 */
export function currentFitAt(course, device, at) {
  let fit = course.films?.[device]?.fit ?? 1;
  for (const record of allRecords(course)) {
    if (record.device === device && record.kind === 'replace' && record.at <= at) fit = record.fit;
  }
  return fit;
}

/**
 * 可被管理端使用的清晰读数。只保留当前代镜片、覆盖足够角度、达到连续观测长度、
 * 且本身没有反光/量程/水膜伪影的读数。
 */
export function clearReadings(course, device, mode, scope = scopeOf(course)) {
  const accepted = [];
  for (const record of allRecords(course)) {
    if (record.device !== device || record.kind !== 'optic') continue;
    if (record.fit == null) continue;
    if (scope.pattern && record.pattern && patternKey(record.pattern) !== scope.pattern) continue;
    const verdict = judgeOptic(record, mode, scope);
    if (!verdict.subject) continue;
    if (verdict.length < mode.spanMin) continue;
    if (mode.eyes === 2 && !verdict.covered) continue;
    // 迟到读数到达时新镜片已经装上，旧代读数不能给新镜片续上持续时间。
    const fitNow = currentFitAt(course, device, verdict.availableAt);
    if (record.fit !== fitNow) continue;
    accepted.push({
      device,
      fit: record.fit,
      start: startOf(record),
      end: endOf(record),
      availableAt: verdict.availableAt,
      late: verdict.availableAt > endOf(record),
      covered: verdict.covered,
      angles: verdict.angles,
      incident: incidentKey(record),
      verdict,
    });
  }
  return accepted.sort((a, b) => a.start - b.start);
}

/** 把读数合并成区间；区间携带是否覆盖全部要求角度、是否迟到。 */
export function clearIntervals(course, device, mode, scope = scopeOf(course)) {
  const readings = clearReadings(course, device, mode, scope);
  const merged = mergeIntervals(readings.map(reading => [reading.start, reading.end]));
  return merged.map(([start, end]) => {
    const inside = readings.filter(reading => reading.start >= start && reading.end <= end);
    return {
      device,
      start,
      end,
      fit: inside[inside.length - 1]?.fit,
      covered: inside.every(reading => reading.covered),
      incidents: inside.map(reading => reading.incident).filter(Boolean),
      readings: inside,
    };
  });
}

/**
 * 双侧结论。eyes=2 时，只有来自不同冷凝事件（incident 不同）的两片清晰段
 * 才能构成“双侧分别实清”；同源提醒只记为相关，不计入双侧。
 */
export function pairClear(course, mode, scope = scopeOf(course)) {
  const perDevice = { L: clearReadings(course, 'L', mode, scope), R: clearReadings(course, 'R', mode, scope) };
  if (mode.eyes === 1) {
    const intervals = mergeReadings(DEVICES.flatMap(device => perDevice[device]), false);
    return { eyes: 1, intervals, correlated: [], perDevice, partialOnly: false, correlatedOnly: false };
  }
  const independent = [];
  const correlated = [];
  for (const left of perDevice.L) {
    for (const right of perDevice.R) {
      const start = Math.max(left.start, right.start);
      const end = Math.min(left.end, right.end);
      if (end <= start) continue;
      const sameIncident = left.incident != null && left.incident === right.incident;
      (sameIncident ? correlated : independent).push({ start, end, left, right });
    }
  }
  const intervals = mergeReadings(independent, true);
  const correlatedIntervals = mergeReadings(correlated, true);
  const hasIndependent = intervals.length > 0;
  const anyClear = perDevice.L.length > 0 || perDevice.R.length > 0;
  return {
    eyes: 2,
    intervals,
    correlated: correlatedIntervals,
    perDevice,
    partialOnly: !hasIndependent && anyClear,
    correlatedOnly: !hasIndependent && correlatedIntervals.length > 0,
  };
}

function mergeReadings(pairs, paired) {
  const sorted = [...pairs].sort((a, b) => a.start - b.start);
  const out = [];
  for (const item of sorted) {
    const last = out[out.length - 1];
    const sameState = paired && last && last.fitState === fitStateOf(item);
    if (last && item.start <= last.end && (!paired || sameState)) {
      last.end = Math.max(last.end, item.end);
      if (paired) last.sources.push(item);
    } else {
      out.push({ start: item.start, end: item.end, fitState: paired ? fitStateOf(item) : undefined, sources: paired ? [item] : undefined });
    }
  }
  return out;
}

function fitStateOf(pair) {
  return `${pair.left.fit}/${pair.right.fit}`;
}

/** 某时刻已经“到达”、可以支撑决策的清晰读数（迟到读数不能回填）。 */
export function clearAt(course, at, modeName = course.lesson?.requested) {
  const mode = course.modes[modeName];
  if (!mode) throw new Error(`没有模式 ${modeName}`);
  const scope = scopeOf(course);
  const per = {};
  for (const device of DEVICES) {
    per[device] = clearReadings(course, device, mode, scope)
      .filter(reading => reading.availableAt <= at)
      .map(reading => [Math.max(reading.start, 0), Math.min(reading.end, at)])
      .filter(([start, end]) => end > start);
  }
  const both =
    per.L.length > 0 &&
    per.R.length > 0 &&
    per.L.some(a => per.R.some(b => Math.min(a[1], b[1]) > Math.max(a[0], b[0])));
  return { at, mode: modeName, per, both, single: mode.eyes === 1 ? per.L.length > 0 || per.R.length > 0 : both };
}

/**
 * 在时间窗内按模式报告可证的清晰范围。附带单片范围、相关提醒与“哪些原因被判掉”，
 * 便于管理端说明“当前可证的图样清晰范围”，而不是只报一个亮度数字。
 */
export function provableScope(course, modeName = course.lesson?.requested, window = lessonSpan(course)) {
  const mode = course.modes?.[modeName];
  if (!mode) throw new Error(`没有模式 ${modeName}`);
  const scope = scopeOf(course);
  const pair = pairClear(course, mode, scope);
  const clip = interval => {
    const start = Math.max(interval.start, window[0]);
    const end = Math.min(interval.end, window[1]);
    return end > start ? { ...interval, start, end } : null;
  };
  const slim = ({ start, end, fit, fitState }) => ({ start, end, ...(fit ? { fit } : {}), ...(fitState ? { fitState } : {}) });
  const intervals = pair.intervals.map(clip).filter(Boolean).map(slim);
  const correlated = pair.correlated.map(clip).filter(Boolean).map(slim);
  const perDevice = {
    L: clearIntervals(course, 'L', mode, scope).map(clip).filter(Boolean).map(slim),
    R: clearIntervals(course, 'R', mode, scope).map(clip).filter(Boolean).map(slim),
  };
  const duration = intervals.reduce((sum, item) => sum + (item.end - item.start), 0);
  const rejected = rejectedReasons(course, mode, scope);
  return {
    mode: modeName,
    eyes: mode.eyes,
    window,
    scope,
    intervals,
    correlated,
    perDevice,
    duration,
    partialOnly: pair.partialOnly && intervals.length === 0,
    correlatedOnly: pair.correlatedOnly && intervals.length === 0,
    rejected,
    notes: describeScope(mode, scope, intervals, perDevice, window, pair, rejected),
  };
}

/** 汇总被判定为“亮但不清”的读数及原因，解释为什么不能关除雾。 */
export function rejectedReasons(course, mode, scope = scopeOf(course)) {
  const out = [];
  for (const record of allRecords(course)) {
    if (record.kind !== 'optic') continue;
    const verdict = judgeOptic(record, mode, scope);
    if (verdict.subject) continue;
    // 亮度看起来够，但被反光、量程、水膜或角度不全挡掉——正是最容易被误当成“看清”的读数。
    const bright = (record.view ?? []).some(value => value >= mode.viewMin);
    out.push({
      device: record.device,
      fit: record.fit,
      span: record.span,
      received: completionOf(record),
      reasons: verdict.reasons.filter(reason => reason !== 'scope'),
      brightButUnclear: bright,
      detail: verdict.perAngle,
    });
  }
  return out;
}

function describeScope(mode, scope, intervals, perDevice, window, pair, rejected) {
  const notes = [];
  for (const device of DEVICES) {
    const list = perDevice[device];
    notes.push(`${NAMES[device]}${list.length ? `可证 ${format(list)}` : '没有达到连续观测长度且无伪影的清晰读数'}`);
  }
  if (mode.eyes === 2) {
    if (intervals.length) notes.push(`双侧分别可证：${format(intervals)}`);
    else if (pair.correlatedOnly) notes.push('两片的提醒来自同一次冷凝，只能算相关变化，不能当作双侧分别实清');
    else if (pair.partialOnly) notes.push('只有单片可证；不能用于要求双侧的动作演示，只可供室内坐席看提示');
    else notes.push('两片都没有可证清晰段');
  } else if (intervals.length) {
    notes.push(`单眼提示可用：${format(intervals)}`);
  }
  const bright = rejected.filter(item => item.brightButUnclear).length;
  if (bright) notes.push(`另有 ${bright} 条读数亮度已达标但被反光/量程/水膜排除，不能据此关除雾`);
  notes.push(`结论只覆盖角度 ${scope.angles.join('/')} 与频段 ${scope.pattern}；换角度或频段需要重新观测`);
  notes.push(`判定窗口 ${window[0]}–${window[1]}`);
  return notes;
}

function format(intervals) {
  return intervals.map(({ start, end, fit }) => `${start}–${end}${fit ? `(第${fit}代)` : ''}`).join('、');
}

/**
 * 除雾是否还能再开一会儿。只有“已经到达、覆盖要求角度与频段、达到连续长度且无伪影”的读数
 * 才允许作为停加热的依据；单纯的亮度上升不算。
 */
export function defogState(course, device, at, modeName = course.lesson?.requested) {
  const mode = course.modes?.[modeName];
  if (!mode) throw new Error(`没有模式 ${modeName}`);
  const scope = scopeOf(course);
  const readings = clearReadings(course, device, mode, scope).filter(reading => reading.availableAt <= at);
  const latest = readings.sort((a, b) => b.end - a.end)[0];
  if (!latest) {
    // 没有任何合格读数，但可能“变得更亮”了。找出 at 之前已到达的亮而不清读数。
    const trap = rejectedReasons(course, mode, scope).filter(
      item => item.device === device && item.brightButUnclear && item.received <= at,
    );
    return {
      device,
      name: NAMES[device],
      at,
      keepHeating: true,
      reason: trap.length
        ? `水膜未散或探头刚换量程时读数反而变亮（${[...new Set(trap.flatMap(item => item.reasons))].join('/')}），不能据此关除雾`
        : '还没有在要求角度与频段上可证的清晰读数',
    };
  }
  // 最近一次清晰观测必须在 at 附近仍在延续；早于 at 结束的读数不能证明现在已看清。
  if (latest.end < at) {
    return {
      device,
      name: NAMES[device],
      at,
      keepHeating: true,
      reason: `最近一次合格清晰观测在 ${latest.end} 已结束，${at} 没有新证据可以停除雾`,
      lastClear: [latest.start, latest.end],
    };
  }
  return {
    device,
    name: NAMES[device],
    at,
    keepHeating: false,
    reason: `当前读数覆盖角度 ${latest.angles.join('/')} 与频段 ${scope.pattern}，且无伪影；水膜仍应在下次开机复测`,
    lastClear: [latest.start, latest.end],
  };
}

/**
 * 两片除雾的合并建议。即使光学上都能停，持续给两片通电也可能触发低温保护；
 * 这里把“要不要继续加热”和“能不能同时加热”分开说。
 */
export function defogPlan(course, at, modeName = course.lesson?.requested) {
  const states = { L: defogState(course, 'L', at, modeName), R: defogState(course, 'R', at, modeName) };
  const keepHeating = states.L.keepHeating || states.R.keepHeating;
  const budget = course.power.limit - course.power.reserve;
  const runTotal = course.films.L.run + course.films.R.run;
  const bothHeatExceeds = runTotal > budget;
  let advice;
  if (keepHeating && bothHeatExceeds) advice = '两片需要继续加热，但持续同时通电会超过可用预算；暂停受影响的镜片或交替供电';
  else if (keepHeating) advice = '按片继续除雾；停加热只看已到达的完整清晰读数';
  else advice = '两片都有当前可证清晰读数；可以停除雾，但下次开机仍要复测不同角度';
  return { at, mode: modeName, states, keepHeating, budget, runTotal, bothHeatExceeds, advice };
}
