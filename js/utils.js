const DAY_MS = 86400000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function uid(prefix = 'id') {
  const c = globalThis.crypto;
  let token;
  if (c && typeof c.randomUUID === 'function') {
    token = c.randomUUID().replace(/-/g, '').slice(0, 16);
  } else if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    c.getRandomValues(bytes);
    token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    token = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  }
  return `${prefix}_${token}`;
}

/* ---------- 金额 ---------- */

/** 将整数“分”格式化为带千分位的金额。 */
export function formatMoney(cents, { symbol = '¥', sign = false } = {}) {
  const value = Math.round(Number(cents) || 0);
  const negative = value < 0;
  const abs = Math.abs(value);
  const yuan = Math.floor(abs / 100);
  const fen = String(abs % 100).padStart(2, '0');
  const grouped = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = sign ? (negative ? '-' : '+') : (negative ? '-' : '');
  return `${prefix}${symbol}${grouped}.${fen}`;
}

export function formatNumber(cents) {
  return formatMoney(cents, { symbol: '' });
}

/**
 * 解析金额输入为整数分。非法、为零、超过 9 位整数时返回 null。
 * grouping=true 时允许千分位逗号与前置货币符号（用于 CSV）。
 */
export function parseAmount(raw, { grouping = false } = {}) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (grouping) {
    s = s.replace(/\s+/g, '').replace(/^[¥￥$€£]/, '').replace(/,/g, '');
  } else {
    s = s.replace(/^[¥￥]\s*/, '').trim();
  }
  if (!/^\d{1,9}(\.\d{0,2})?$/.test(s)) return null;
  const [intPart, frac = ''] = s.split('.');
  const cents = Number(intPart) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

export function centsToInput(cents) {
  return (Math.round(cents) / 100).toFixed(2);
}

/* ---------- 日期 ---------- */

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function endOfDay(d) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function addMonths(d, n) {
  const x = new Date(d);
  const day = x.getDate();
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  x.setDate(Math.min(day, daysInMonth(x.getFullYear(), x.getMonth())));
  return x;
}

export function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}

export function endOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
}

export function startOfYear(d) {
  return new Date(d.getFullYear(), 0, 1, 0, 0, 0, 0);
}

export function endOfYear(d) {
  return new Date(d.getFullYear(), 11, 31, 23, 59, 59, 999);
}

/** 周一为一周的开始。 */
export function startOfWeek(d) {
  const x = startOfDay(d);
  const offset = (x.getDay() + 6) % 7;
  return addDays(x, -offset);
}

/** 两个日期（只取本地年月日）之间相差的天数，含首尾。 */
export function daysBetweenInclusive(a, b) {
  const A = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const B = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((B - A) / DAY_MS) + 1;
}

export function formatDateISO(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
}

export function formatTimeHM(d) {
  const x = new Date(d);
  return `${pad2(x.getHours())}:${pad2(x.getMinutes())}`;
}

export function formatTimeHMS(d) {
  const x = new Date(d);
  return `${pad2(x.getHours())}:${pad2(x.getMinutes())}:${pad2(x.getSeconds())}`;
}

export function formatMonthCN(d) {
  const x = new Date(d);
  return `${x.getFullYear()}年${x.getMonth() + 1}月`;
}

export function formatDayCN(d, { weekday = false } = {}) {
  const x = new Date(d);
  const base = `${x.getFullYear()}年${x.getMonth() + 1}月${x.getDate()}日`;
  return weekday ? `${base} ${WEEKDAYS[x.getDay()]}` : base;
}

export function formatShortDayCN(d) {
  const x = new Date(d);
  return `${x.getMonth() + 1}月${x.getDate()}日`;
}

export function formatDateTimeCN(ts) {
  const x = new Date(ts);
  return `${formatDayCN(x)} ${formatTimeHM(x)}`;
}

export function weekdayCN(d) {
  return WEEKDAYS[new Date(d).getDay()];
}

/** 解析 YYYY-MM-DD，返回本地零点 Date；非法返回 null。 */
export function parseDateOnly(str) {
  if (typeof str !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

/**
 * 合并日期与时间（支持 YYYY-MM-DD、YYYY/M/D；HH:mm 或 HH:mm:ss），返回本地 Date 或 null。
 */
export function combineDateTime(dateStr, timeStr) {
  if (typeof dateStr !== 'string' || typeof timeStr !== 'string') return null;
  const dm = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(dateStr.trim());
  if (!dm) return null;
  const y = Number(dm[1]);
  const mo = Number(dm[2]);
  const d = Number(dm[3]);
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!tm) return null;
  const hh = Number(tm[1]);
  const mm = Number(tm[2]);
  const ss = tm[3] === undefined ? 0 : Number(tm[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return null;
  const dt = new Date(y, mo - 1, d, hh, mm, ss, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

/** 北京时间等无夏令时地区用本地构造即可；此函数用于把界面日期锚点归一到当日零点。 */
export function normalizeDay(d) {
  return startOfDay(d);
}
