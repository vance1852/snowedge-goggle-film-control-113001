// 交换资料的文本层：UTF-8、十六进制分片与回环报文。
// 这里只做无损还原；所有“资料是否可信”的判断留给调用方。

/** 以字节为准解码。去掉 UTF-8 BOM，非法序列直接拒绝，不替换成 U+FFFD。 */
export function decodeUtf8(bytes, label = '资料') {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const body = view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf ? view.subarray(3) : view;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch (cause) {
    throw new Error(`${label}不是合法 UTF-8：${cause.message}`, { cause });
  }
}

/** 行分隔统一成 \n；不改变任何行内字符。 */
export function normalizeText(text) {
  return String(text).replace(/\r\n?/g, '\n');
}

/** 图样频段写成“角度/周期”，也接受对象。频段参与判定的是等值比较。 */
export function patternKey(pattern) {
  if (pattern && typeof pattern === 'object') {
    const angle = pattern.angle ?? 0;
    const period = pattern.period ?? pattern.px ?? pattern.band ?? 0;
    return `${angle}/${period}`;
  }
  return String(pattern);
}

/** 界面尺寸换成能经线缆传出的整数微米，避免浮点在两端不一致。 */
export function toMicrometres(metres) {
  return Math.round(Number(metres) * 1e6);
}

/** 离线状态里的偏移量必须是非负 32 位整数；负数转无符号会变大，先拦下。 */
export function toUint32(value, label = '偏移量') {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 0xffffffff) {
    throw new RangeError(`${label}必须是非负 32 位整数，收到 ${value}`);
  }
  return number >>> 0;
}

/**
 * 十六进制转字节。只看拼接后的整体：
 * 分片边界没有消息含义，不能在每个分片内各自补齐。
 */
export function hexToBytes(text) {
  const source = String(text);
  if (source.length % 2 !== 0) throw new Error('十六进制内容拼接后字节数不成对');
  const out = new Uint8Array(source.length / 2);
  const nibble = code => {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 65 && code <= 70) return code - 55;
    if (code >= 97 && code <= 102) return code - 87;
    throw new Error(`十六进制内容含非十六进制字符 ${JSON.stringify(String.fromCharCode(code))}`);
  };
  for (let index = 0; index < out.length; index++) {
    out[index] = (nibble(source.charCodeAt(2 * index)) << 4) | nibble(source.charCodeAt(2 * index + 1));
  }
  return out;
}

/**
 * 把一次连接收到的十六进制分片按到达顺序拼接，再统一解码。
 * 先拼后解：分片边界没有消息含义，不能在每个分片内各自补齐或各自校验奇偶。
 */
export function joinHexChunks(chunks) {
  return chunks.map(chunk => String(chunk)).join('');
}

/**
 * 把一次连接收到的分片按到达顺序拼接，再按换行解析 JSON。
 * 空行忽略；不完整的最后一行视为错误，而不是悄悄丢掉。
 */
export function parseWireChunks(chunks) {
  const hex = joinHexChunks(chunks);
  const bytes = Buffer.from(hexToBytes(hex));
  const text = normalizeText(decodeUtf8(bytes, '回环报文'));
  if (text !== '' && !text.endsWith('\n')) throw new Error('回环报文最后一行没有换行，可能在传输中被截断');
  const lines = text.split('\n').filter(line => line.trim() !== '');
  return lines.map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (cause) {
      throw new Error(`回环报文第 ${index + 1} 行不是有效 JSON：${cause.message}`, { cause });
    }
  });
}

/** 与 locale 无关的稳定排序。 */
export function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
