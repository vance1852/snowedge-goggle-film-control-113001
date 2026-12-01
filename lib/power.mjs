// 共用电源上的两片电膜。冷启动与稳定运行的电流不同，两片共享同一个合成电源。
// 任何加功率都要同时考虑：另一片的当前实有电流、它可能仍保留的电膜指令、
// 以及冷启动压降的叠加是否触及低温保护。

import { currentFitAt, NAMES } from './optics.mjs';
import { allRecords, startOf } from './records.mjs';

export const DEVICES = ['L', 'R'];

export function emptyDraw() {
  return { L: 0, R: 0 };
}

export function ensureDraw(draw) {
  return { L: Number(draw?.L ?? 0), R: Number(draw?.R ?? 0) };
}

export function totalOf(draw) {
  const value = ensureDraw(draw);
  return value.L + value.R;
}

/** 该镜片此刻的功率需求：冷启动期间是 startup，稳定后是 run。 */
export function demandOf(course, device, cooling = false) {
  const film = course.films[device];
  return cooling ? film.startup : film.run;
}

export function budgetOf(course) {
  return course.power.limit - course.power.reserve;
}

/**
 * 冷启动压降的叠加：同时启动时峰值是各片 startup 之和，
 * 而不是先算一片 startup、另一片按 run 低估。
 */
export function coldStartPlan(course, devices = DEVICES, draw = emptyDraw()) {
  const next = ensureDraw(draw);
  for (const device of devices) next[device] = Math.max(next[device], demandOf(course, device, true));
  const total = totalOf(next);
  const allowed = total + course.power.reserve <= course.power.limit;
  return {
    devices,
    draw: next,
    total,
    allowed,
    headroom: budgetOf(course) - total,
    simultaneous: devices.length > 1,
    reason: allowed
      ? `${devices.map(device => NAMES[device]).join('+')} 可冷启动，峰值 ${total}，保留 ${course.power.reserve} 后仍不超过 ${course.power.limit}`
      : `${devices.map(device => NAMES[device]).join('+')} 同时冷启动要 ${total}，再加保留 ${course.power.reserve} 超过 ${course.power.limit}；需要交替启动或先暂停一片`,
  };
}

/** 终端是否保留着某片的电膜指令；保留不等于正在加热。 */
export function retainedCommands(course) {
  const commands = [];
  for (const record of allRecords(course)) {
    if (record.kind === 'cmd') commands.push({ device: record.device, fit: record.fit, at: record.at, on: true });
    if (record.kind === 'replace') commands.push({ device: record.device, fit: record.fit, at: record.at, on: false });
  }
  return commands;
}

/** 回放实际供电样本（drive）与终端回传。 */
export function replayDrive(course) {
  const samples = [];
  for (const record of allRecords(course)) {
    if (record.kind === 'drive') {
      samples.push({
        device: record.device,
        fit: record.fit,
        span: record.span,
        current: record.current ?? [],
        sleep: record.sleep === true || record.protected === true,
      });
    }
  }
  return { samples, commands: retainedCommands(course) };
}

/**
 * 终端一次回传的合并：terminal 条目可以来自另一次开机，
 * 只补缺失字段，不覆盖已有观测，也不跨镜片代数。
 */
export function mergeTerminal(course, updates, fitByDevice = {}) {
  return updates.map(update => {
    const at = update.span?.[0] ?? update.at ?? 0;
    const fit = update.fit ?? fitByDevice[update.device] ?? currentFitAt(course, update.device, at);
    return { ...update, fit, source: 'terminal' };
  });
}

/**
 * 某时刻两片的实有电流。优先用终端回传；否则沿用最新的 drive 样本并标注 stale。
 * 保留的 cmd 只作为 commanded 提示，绝不换算成功率。
 */
export function powerAt(course, at, terminal = []) {
  const { samples } = replayDrive(course);
  const per = {};
  for (const device of DEVICES) {
    const fit = currentFitAt(course, device, at);
    const merged = terminal
      .filter(item => item.device === device && (item.span?.[0] ?? item.at ?? 0) <= at)
      .sort((a, b) => (b.span?.[0] ?? b.at) - (a.span?.[0] ?? a.at))[0];
    const sample = samples
      .filter(item => item.device === device && item.span[0] <= at)
      .sort((a, b) => b.span[0] - a.span[0])[0];
    if (merged) {
      per[device] = { source: 'terminal', current: merged.current?.[0] ?? 0, fit: merged.fit ?? fit, stale: false };
    } else if (sample) {
      const inside = at >= sample.span[0] && at < sample.span[1];
      per[device] = {
        source: 'drive',
        current: inside ? (sample.current?.[0] ?? 0) : (sample.current?.[1] ?? 0),
        fit: sample.fit,
        stale: !inside,
        sleep: sample.sleep,
        commanded: retainedCommands(course).some(
          command => command.device === device && command.on && command.at <= at && command.fit === fit,
        ),
      };
    } else {
      per[device] = { source: 'none', current: 0, fit, stale: true, commanded: false };
    }
  }
  const total = per.L.current + per.R.current;
  return {
    at,
    per,
    total,
    limit: course.power.limit,
    reserve: course.power.reserve,
    withinLimit: total + course.power.reserve <= course.power.limit,
  };
}

/**
 * 从一个 draw 出发把某片加到目标功率。
 * 另一片若正处在冷启动，必须按 startup 占位，不能按 run 少算。
 */
export function tryIncrease(course, draw, device, { startup = false, otherStartup = false } = {}) {
  const current = ensureDraw(draw);
  const other = device === 'L' ? 'R' : 'L';
  const baseline = { ...current };
  if (otherStartup) baseline[other] = Math.max(baseline[other], demandOf(course, other, true));
  const proposed = { ...baseline, [device]: Math.max(baseline[device], demandOf(course, device, startup)) };
  const total = totalOf(proposed);
  const allowed = total + course.power.reserve <= course.power.limit;
  const from = current[device];
  const to = proposed[device];
  return {
    allowed,
    device,
    from,
    to,
    total,
    headroom: budgetOf(course) - total,
    otherHeld: otherStartup ? NAMES[other] + '仍在冷启动' : null,
    reason: allowed
      ? `${NAMES[device]}可从 ${from} 加到 ${to}；总电流 ${total}，可用预算 ${budgetOf(course)}`
      : `${NAMES[device]}想从 ${from} 加到 ${to}，总电流会到 ${total}，超过可用预算 ${budgetOf(course)}；` +
        (otherStartup ? `${NAMES[other]}仍在冷启动，先等它回落` : `共用电源的${NAMES[other]}要先降功率或暂停`),
  };
}

/**
 * 交替供电：启动一片时另一片暂停（降到 0），启动完成回落到 run 后再换下一片。
 * 这样任一时刻只有一个冷启动峰值。若连交替后两片运行电流都超预算，则明确失败。
 */
export function alternatePlan(course, devices = DEVICES) {
  const steps = [];
  let draw = emptyDraw();
  for (const device of devices) {
    // 交替供电：启动一片时另一片暂停到 0，任一时刻只有一个冷启动峰值。
    const paused = { ...draw, L: 0, R: 0, [device]: 0 };
    const plan = tryIncrease(course, paused, device, { startup: true });
    if (!plan.allowed) return { ok: false, reason: plan.reason, steps, draw };
    steps.push({ action: 'start', start: device, pause: devices.filter(other => other !== device), from: plan.from, to: plan.to, total: plan.total });
    draw = { ...paused, [device]: demandOf(course, device, false) };
  }
  // 全部预热完成后，把各片从 0 恢复到运行电流。
  for (const device of devices) {
    if (draw[device] === demandOf(course, device, false)) continue;
    const plan = tryIncrease(course, draw, device, { startup: false });
    if (!plan.allowed) return { ok: false, reason: plan.reason, steps, draw, final: { ...draw } };
    steps.push({ action: 'resume', start: device, from: plan.from, to: plan.to, total: plan.total });
    draw = { ...draw, [device]: demandOf(course, device, false) };
  }
  const runTotal = totalOf(draw);
  return {
    ok: runTotal + course.power.reserve <= course.power.limit,
    steps,
    final: draw,
    finalTotal: runTotal,
    reason:
      runTotal + course.power.reserve <= course.power.limit
        ? `依次启动、每次只给一片冷启动；两片最终回到运行电流合计 ${runTotal}，仍在预算内`
        : `交替启动可以完成，但两片运行电流合计 ${runTotal} 加保留 ${course.power.reserve} 超过 ${course.power.limit}；只能长期维持单片供电`,
  };
}

/** 硬件回读不足时仍能保证的显示模式。 */
export function degradedMode(course, modeName = course.lesson?.requested) {
  const mode = course.modes?.[modeName];
  const desk = course.modes?.desk;
  if (!mode) return { mode: null, eyes: 0, reason: `没有模式 ${modeName}` };
  if (mode.eyes === 1) return { mode: modeName, eyes: 1, reason: '单眼模式不依赖另一片的回读' };
  if (!desk) return { mode: null, eyes: 0, reason: '没有可降级的单眼模式，不能承诺任何画面' };
  return {
    mode: 'desk',
    eyes: desk.eyes ?? 1,
    reason: `无法确认双侧实有供电时降为单眼提示；只有一片可证清晰时也只保证 ${desk.eyes ?? 1} 眼`,
  };
}
