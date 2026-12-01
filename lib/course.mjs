// 课程办理：在剩余时间、终端保留的电膜指令和共用电源预算下给出可执行安排，
// 并留下可追查的调整记录——每片为什么能/不能加功率。
//
// 时间线约定：课程从 lesson.at 开始，到 lesson.end 结束。
// 判断“当时能做什么”只用 at 之前已经到达的读数；事后回看才用全部记录。

import {
  clearReadings,
  currentFitAt,
  lessonSpan,
  NAMES,
  provableScope,
  scopeOf,
} from './optics.mjs';
import {
  alternatePlan,
  budgetOf,
  coldStartPlan,
  demandOf,
  degradedMode,
  ensureDraw,
  mergeTerminal,
  powerAt,
  totalOf,
  tryIncrease,
} from './power.mjs';
import { allRecords, completionOf } from './records.mjs';

/**
 * 只保留在 at 之前已经到达的记录（received 或观测结束不晚于 at）。
 * 迟到读数即使在时间上落在过去，也不能用来支撑 at 时刻的决定。
 */
export function evidenceAt(course, at) {
  const available = record => completionOf(record) <= at;
  return {
    ...course,
    events: allRecords(course).filter(available),
    later: [],
  };
}

/** 某片在课程窗口内是否已有可证清晰段；按“已到达”过滤，而不是按观测时间。 */
export function deviceStatusAt(course, device, modeName, at, window) {
  const mode = course.modes[modeName];
  if (!mode) throw new Error(`没有模式 ${modeName}`);
  const scope = scopeOf(course);
  const readings = clearReadings(course, device, mode, scope).filter(reading => reading.availableAt <= at);
  const clipped = readings
    .map(reading => [Math.max(reading.start, window[0]), Math.min(reading.end, window[1])])
    .filter(([start, end]) => end > start);
  const duration = clipped.reduce((sum, [start, end]) => sum + (end - start), 0);
  const clear = duration >= mode.spanMin;
  // 清晰段完全落在课程开始之前时，只能作为历史证据，不能支撑本次课内的新承诺。
  const beforeLesson = clear && Math.max(...clipped.map(([, end]) => end)) < window[0];
  return {
    device,
    name: NAMES[device],
    fit: currentFitAt(course, device, at),
    clear,
    duration,
    window: clipped,
    required: mode.spanMin,
    beforeLesson,
    // 最近一次清晰观测的结束时刻，用于说明证据有多新。
    lastClearEnd: clipped.length ? Math.max(...clipped.map(([, end]) => end)) : null,
    reason: clear
      ? beforeLesson
        ? `${NAMES[device]}在窗口内有 ${duration} 个连续单位可证，但整段都在课程开始前结束；要用于本次课需重新观测`
        : `${NAMES[device]}在窗口内有 ${duration} 个连续单位可证，达到 ${mode.spanMin}`
      : readings.length === 0
        ? `${NAMES[device]}没有在该模式下可证的读数`
        : `${NAMES[device]}的清晰段落在窗口内只有 ${duration} 个单位，不足 ${mode.spanMin}`,
  };
}

/**
 * 逐片追查：从当前实有电流出发，把该片加到 startup/run 为什么行或不行。
 * 明确记录另一片当前电流、是否还保留指令、以及两片同时冷启动的叠加峰值。
 */
export function explainIncrease(course, device, at, { terminal = [], startup = true } = {}) {
  const power = powerAt(course, at, mergeTerminal(course, terminal));
  const other = device === 'L' ? 'R' : 'L';
  const draw = ensureDraw({ L: power.per.L.current, R: power.per.R.current });
  const single = tryIncrease(course, draw, device, { startup });
  // 另一片也冷启动时的叠加，用来看“是不是它挡住了”。
  const bothPeak = coldStartPlan(course, [device, other], draw);
  const current = power.per[device];
  return {
    at,
    device,
    name: NAMES[device],
    fit: current.fit,
    target: startup ? 'startup' : 'run',
    from: single.from,
    to: single.to,
    total: single.total,
    budget: budgetOf(course),
    allowed: single.allowed,
    headroom: single.headroom,
    blockedBy: single.allowed ? null : other,
    other: {
      device: other,
      name: NAMES[other],
      current: draw[other],
      fit: power.per[other].fit,
      stale: power.per[other].stale,
      sleep: power.per[other].sleep ?? false,
      commanded: power.per[other].commanded ?? false,
      startupDemand: demandOf(course, other, true),
    },
    ifBothColdStart: {
      total: bothPeak.total,
      allowed: bothPeak.allowed,
      headroom: bothPeak.headroom,
    },
    why: single.allowed
      ? single.reason
      : `${single.reason}。另一片${NAMES[other]}当前 ${draw[other]} 且${
          power.per[other].commanded ? '仍保留电膜指令' : '没有新增指令'
        }；两片同时冷启动要 ${bothPeak.total}，余量 ${bothPeak.headroom}，低于保留 ${course.power.reserve}，所以不能同时加。`,
    currentStale: current.stale,
    retainedCommand: current.commanded ?? false,
  };
}

/**
 * 生成课程办理方案。默认 at 为课程开始时刻。
 * 只使用已到达的读数；未来记录不属于“当时可证”的依据。
 */
export function planLesson(course, { at = course.lesson?.at ?? 0, terminal = [], latency = 0 } = {}) {
  const modeName = course.lesson?.requested ?? 'demo';
  const mode = course.modes[modeName];
  if (!mode) throw new Error(`没有模式 ${modeName}`);
  const window = lessonSpan(course);
  const start = Math.max(at, window[0]);
  const remaining = Math.max(0, window[1] - start);
  const known = evidenceAt(course, at);
  const scope = scopeOf(course);

  const status = {};
  // 用整个课程窗口评估已有读数；是否早于课程结束由 beforeLesson 单独表达。
  for (const device of ['L', 'R']) status[device] = deviceStatusAt(known, device, modeName, at, [window[0], window[1]]);

  const power = powerAt(course, start, mergeTerminal(course, terminal));
  const draw = { L: power.per.L.current, R: power.per.R.current };

  const bothCold = coldStartPlan(course, ['L', 'R'], draw);
  const single = {
    L: explainIncrease(course, 'L', start, { terminal }),
    R: explainIncrease(course, 'R', start, { terminal }),
  };
  const alternate = alternatePlan(course, ['L', 'R']);

  // 冷启动从 startup 回落到 run 的差额，当作最保守的再观测等待；另加观测时延。
  const warmup = device => Math.max(0, course.films[device].startup - course.films[device].run);
  // 时间线只推进两片的冷启动回落（用 startup−run 近似），观测时延另算；
  // 这样复测起点不会因为两片都还要再暖一遍而被重复相加。
  const warmest = Math.max(warmup('L'), warmup('R'));
  const recheckAt = start + warmest + latency;
  const feasibleBy = recheckAt + mode.spanMin;

  const options = buildOptions({ course, mode, modeName, status, remaining, window, alternate, recheckAt, feasibleBy, single, power, terminal, bothCold });
  const recommended = options.find(option => option.viable) ?? options.find(option => option.kind === 'wait-recheck');

  return {
    at,
    start,
    window,
    remaining,
    mode: modeName,
    scope,
    status,
    power,
    attempts: {
      bothColdStart: bothCold,
      single,
      alternate,
    },
    recheckAt,
    feasibleBy,
    fitsRemaining: feasibleBy < window[1],
    options,
    recommended,
    display: guaranteedDisplay({ course, modeName, status, power, terminal }),
    notes: planNotes({ course, mode, modeName, status, power, remaining, recheckAt, feasibleBy, window, latency }),
  };
}

function buildOptions({ course, mode, modeName, status, remaining, window, alternate, recheckAt, feasibleBy, single, power, terminal, bothCold }) {
  const options = [];
  const desk = course.modes.desk;
  // 课程开始前就结束的清晰段只能证明当时看清过，不能支撑本次课内的新承诺。
  const fresh = item => item.clear && !item.beforeLesson;
  // 没有可信的实有供电回读，就不能把它列为可执行的显示承诺。
  const readback = { L: !power.per.L.stale, R: !power.per.R.stale };
  const freshReadable = ['L', 'R'].filter(device => fresh(status[device]) && readback[device]);
  const dualStatus = freshReadable.length === 2;

  options.push({
    kind: 'both',
    title: '维持双侧演示',
    viable: dualStatus,
    reason: dualStatus
      ? '两片在课程窗口内都已有达到连续观测长度、且能读到实有供电的清晰段'
      : (() => {
          const parts = [];
          for (const device of ['L', 'R']) {
            const item = status[device];
            if (!item.clear) parts.push(item.reason);
            else if (!readback[device]) parts.push(`${item.name}虽有清晰段，但实有供电没有回读，不能确认正在显示`);
          }
          return parts.join('；') + '；所以现在不能承诺双侧';
        })(),
    needs: dualStatus ? [] : ['先让两片各自达到清晰，并拿到两片的实有供电回读'],
  });

  const clearDevices = ['L', 'R'].filter(device => fresh(status[device]));
  const singleDevice = freshReadable[0] ?? clearDevices[0] ?? null;
  const singleReadable = singleDevice != null && readback[singleDevice];
  const deskEyes = desk?.eyes ?? 1;
  const singleViable = singleDevice != null && singleReadable && deskEyes <= 1;
  options.push({
    kind: 'single-eye',
    title: modeName === 'desk' ? '维持单眼提示' : '降为室内提示',
    mode: desk ? 'desk' : null,
    device: singleDevice,
    viable: singleViable,
    reason: singleViable
      ? `${NAMES[singleDevice]}有本次课内可证的清晰段与供电回读；按 ${deskEyes} 眼提示，不能用于双侧动作演示`
      : singleDevice == null
        ? '两片都没有本次课内可证的清晰段，降级也不能凭空承诺清晰'
        : !singleReadable
          ? `${NAMES[singleDevice]}的清晰段可证，但该片实有供电没有回读；先等回传再承诺单眼提示`
          : `桌面模式要求 ${deskEyes} 眼，当前配置不能靠单片保证`,
    needs: singleViable ? ['确认坐席只看单侧提示'] : ['等一片有清晰段且拿得到供电回读'],
  });

  options.push({
    kind: 'alternate',
    title: '暂停一片、交替供电',
    // 恰好到课程结束不算可执行：必须留出至少一个单位的实际演示时间。
    viable: alternate.ok && feasibleBy < window[1],
    steps: alternate.steps,
    recheckAt,
    feasibleBy,
    reason: !alternate.ok
      ? alternate.reason
      : feasibleBy < window[1]
        ? `先暂停一片再启动另一片，回落后再换回；最早 ${recheckAt} 复测，凑满 ${mode.spanMin} 个单位要到 ${feasibleBy}，课程还剩 ${window[1] - feasibleBy} 个单位`
        : `交替启动本身可行，但最早 ${feasibleBy} 才能凑满连续观测，留给课程结束 ${window[1]} 的时间不足以真正演示`,
    needs: ['暂停期间另一片不加热', '复测确认两片都达到连续清晰'],
  });

  options.push({
    kind: 'wait-recheck',
    title: '只复测、不加热',
    viable: remaining >= mode.spanMin && recheckAt + mode.spanMin <= window[1],
    recheckAt,
    feasibleBy,
    reason:
      remaining >= mode.spanMin && feasibleBy < window[1]
        ? `剩余 ${remaining} 个单位够一次 ${mode.spanMin} 长度的复测，最早 ${recheckAt} 起测；复测前不给新承诺`
        : feasibleBy >= window[1]
          ? `按冷启动回落估算，最早 ${feasibleBy} 才能凑满 ${mode.spanMin} 长度的复测，已没有实际剩余时间`
          : `剩余 ${remaining} 个单位不足以完成 ${mode.spanMin} 长度的复测`,
    needs: ['保持现状态', '用下一批不同角度的读数判定'],
  });

  options.push({
    kind: 'degrade-display',
    title: '硬件回读不足时的保守显示',
    viable: true,
    ...degradedMode(course, modeName),
    reason:
      power.per.L.stale || power.per.R.stale
        ? '至少一片的实有电流是旧读数或缺失，不能按当前功率继续加码；显示退回不依赖双侧供电的模式'
        : '回读齐全，可维持请求模式；任一回读缺失时退回单眼提示',
    needs: terminal.length ? [] : ['等待终端回传实际供电与休眠保护'],
  });

  return options;
}

function guaranteedDisplay({ course, modeName, status, power, terminal }) {
  const mode = course.modes[modeName];
  const readbackComplete = terminal.length > 0 && !power.per.L.stale && !power.per.R.stale;
  // 课程开始前结束的清晰段只能作为历史证据，不能支撑本次课内的新承诺。
  const fresh = item => item.clear && !item.beforeLesson;
  // 可证清晰还要求该片的实有供电有回读；回读缺失时连单眼也不作保证。
  const readable = item => !power.per[item.device].stale;
  const bothClear = fresh(status.L) && fresh(status.R) && readable(status.L) && readable(status.R);
  const singleClear = (fresh(status.L) && readable(status.L)) || (fresh(status.R) && readable(status.R));
  if (readbackComplete && bothClear && mode.eyes === 2) {
    return { mode: modeName, eyes: 2, guaranteed: true, reason: '两片实有供电与清晰度都有回读，可按请求模式显示' };
  }
  // 只有一片可证时，无论回读齐不齐，都只能保证单眼提示。
  if (singleClear) {
    const device = fresh(status.L) ? 'L' : 'R';
    return {
      mode: course.modes.desk ? 'desk' : null,
      eyes: 1,
      device,
      guaranteed: true,
      reason: `${NAMES[device]}有本次课内可证的清晰段，另一片没有；只保证单眼提示`,
    };
  }
  return { mode: null, eyes: 0, guaranteed: false, reason: '本次课内没有可证的清晰段，不能承诺任何“已看清”的显示；先复测再开画面' };
}

function planNotes({ course, mode, modeName, status, power, remaining, recheckAt, feasibleBy, window, latency = 0 }) {
  const notes = [];
  notes.push(`课程模式 ${modeName} 要求 ${mode.eyes} 眼、view≥${mode.viewMin}、flare≤${mode.flareMax}、连续 ${mode.spanMin}`);
  notes.push(`判定窗口 ${window[0]}–${window[1]}，从开始起剩余 ${remaining} 个单位`);
  for (const device of ['L', 'R']) {
    const item = status[device];
    notes.push(
      item.clear
        ? `${item.name}可证：${item.window.map(([start, end]) => `${start}–${end}`).join('、')}`
        : `${item.name}不可证：${item.reason}`,
    );
  }
  if (power.per.L.stale || power.per.R.stale) notes.push('终端回读不完整：旧读数只能说明“曾经”的电流，不能当作正在加热');
  if (power.per.L.commanded || power.per.R.commanded) notes.push('存在保留的 cmd，但 cmd 只为下发，不能换算成实有功率');
  notes.push(`按两片中最长的 startup−run 估计冷启动回落（+观测时延 ${latency}），最早复测 ${recheckAt}；凑满连续 ${mode.spanMin} 要到 ${feasibleBy}`);
  notes.push(
    feasibleBy < window[1]
      ? `复测窗口仍在课程剩余时间内，留 ${window[1] - feasibleBy} 个单位真正演示`
      : '复测窗口到课程结束才凑满，没有实际演示时间；只能降级或改约',
  );
  return notes;
}

/**
 * 结束后回看：用全部记录说明实际可证的清晰范围、丢弃的迟到读数与每次调整的因果。
 * 这是事后核对，不能反过来当作当时的决策依据。
 */
export function retrospective(course) {
  const span = lessonSpan(course);
  const modes = {};
  for (const name of Object.keys(course.modes ?? {})) modes[name] = provableScope(course, name, span);
  const requested = course.lesson?.requested;
  const discarded = [];
  for (const record of allRecords(course)) {
    if (record.kind !== 'optic' || record.fit == null) continue;
    const received = completionOf(record);
    const fitNow = currentFitAt(course, record.device, received);
    if (record.fit !== fitNow) {
      discarded.push({
        device: record.device,
        name: NAMES[record.device],
        fit: record.fit,
        currentFit: fitNow,
        span: record.span,
        received,
        reason: `${NAMES[record.device]}已换到第 ${fitNow} 代镜片，第 ${record.fit} 代读数迟到 ${received} 才到，不能计入新镜片的连续清晰`,
      });
    }
  }
  return { scope: scopeOf(course), requested, modes, discarded, audit: buildAudit(course) };
}

/** 每次功率/模式调整的审计条目，可按设备筛选。 */
export function buildAudit(course, { terminal = [] } = {}) {
  const entries = [];
  for (const device of ['L', 'R']) {
    const at = course.lesson?.at ?? 0;
    const trace = explainIncrease(course, device, at, { terminal });
    entries.push({ step: entries.length + 1, action: 'increase', ...trace });
  }
  for (const record of allRecords(course)) {
    if (record.kind === 'replace') {
      entries.push({
        step: entries.length + 1,
        at: record.at,
        action: 'fit-change',
        device: record.device,
        name: NAMES[record.device],
        toFit: record.fit,
        reason: `${NAMES[record.device]}换成第 ${record.fit} 代镜片；此前读数不延续到新镜片`,
      });
    }
  }
  return entries.sort((a, b) => a.at - b.at || a.step - b.step);
}

/** 老师换一个合成镜型与一份新课程配置时，仍走同一条路径。 */
export function prepare(course, options = {}) {
  return { plan: planLesson(course, options), after: retrospective(course) };
}
