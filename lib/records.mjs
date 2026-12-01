// 记录索引：events 与 later 统一按观测起点排序，并区分观测时间与到达时间。

export function normaliseRecord(record) {
  if (!record || typeof record !== 'object') throw new TypeError('记录必须是对象');
  if (typeof record.device !== 'string' || record.device === '') throw new Error('记录缺少 device');
  if (typeof record.kind !== 'string' || record.kind === '') throw new Error(`记录缺少 kind（device=${record.device}）`);
  if (record.kind === 'replace' || record.kind === 'cmd') {
    if (!Number.isFinite(record.at)) throw new Error(`${record.kind} 记录缺少 at（device=${record.device}）`);
  } else if (record.kind === 'drive' || record.kind === 'optic') {
    if (!Array.isArray(record.span) || record.span.length !== 2) {
      throw new Error(`${record.kind} 记录缺少 span（device=${record.device}）`);
    }
    const [start, end] = record.span;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      throw new Error(`${record.kind} 记录 span 无效（device=${record.device}）`);
    }
  }
  return record;
}

/** 记录开始观测的时刻：区间记录取 span[0]，瞬时记录取 at。 */
export function startOf(record) {
  return record.span ? record.span[0] : record.at;
}

/** 观测结束时刻，不考虑报文何时到达。 */
export function endOf(record) {
  return record.span ? record.span[1] : record.at;
}

/**
 * 一条读数真正可用于决策的时刻：观测结束，且报文已经到达。
 * received 晚于观测结束说明是迟到读数，不能回填到观测的那段时间。
 */
export function completionOf(record) {
  return Math.max(endOf(record), Number.isFinite(record.received) ? record.received : endOf(record));
}

export function allRecords(course) {
  const out = [];
  for (const bucket of ['events', 'later']) {
    for (const record of course[bucket] ?? []) out.push(normaliseRecord(record));
  }
  return out.sort((a, b) => startOf(a) - startOf(b) || a.device.localeCompare(b.device));
}

/** 把区间按边界切开，用于换镜片时截断连续观测。 */
export function splitInterval([start, end], boundaries) {
  const cuts = boundaries.filter(boundary => boundary > start && boundary < end).sort((a, b) => a - b);
  const pieces = [];
  let cursor = start;
  for (const cut of cuts) {
    if (cut > cursor) pieces.push([cursor, cut]);
    cursor = cut;
  }
  if (end > cursor) pieces.push([cursor, end]);
  return pieces;
}

/** 合并重叠或首尾相接的区间。 */
export function mergeIntervals(intervals) {
  const sorted = intervals
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  return merged;
}

export function overlapDuration(intervals, [start, end] = [-Infinity, Infinity]) {
  let total = 0;
  for (const [a, b] of intervals) total += Math.max(0, Math.min(b, end) - Math.max(a, start));
  return total;
}
