import { escapeHTML } from './utils.js';

export const CHART_BASE_SLOT = 48;
export const CHART_HEIGHT = 232;
export const CHART_AXIS_WIDTH = 58;
const PAD_T = 16;
const PAD_B = 32;

/** 取 1 / 2 / 2.5 / 5 / 10 × 10^n 的“好看”刻度步长（单位：分）。 */
export function niceStep(rough) {
  if (!(rough > 0)) return 1;
  const exponent = Math.floor(Math.log10(rough));
  const fraction = rough / 10 ** exponent;
  let nice;
  if (fraction <= 1) nice = 1;
  else if (fraction <= 2) nice = 2;
  else if (fraction <= 2.5) nice = 2.5;
  else if (fraction <= 5) nice = 5;
  else nice = 10;
  const step = nice * 10 ** exponent;
  return Math.max(1, step);
}

function trimZeros(str) {
  return str.includes('.') ? str.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : str;
}

/** 坐标轴金额：紧凑、不带多余小数；负数带负号。 */
export function formatAxisMoney(cents) {
  const value = Number(cents) || 0;
  const sign = value < 0 ? '-' : '';
  const yuan = Math.abs(value) / 100;
  if (yuan >= 1e8) return sign + '¥' + trimZeros((yuan / 1e8).toFixed(yuan >= 1e9 ? 0 : 1)) + '亿';
  if (yuan >= 1e4) return sign + '¥' + trimZeros((yuan / 1e4).toFixed(yuan >= 1e5 ? 0 : 1)) + '万';
  const isInt = Math.abs(yuan - Math.round(yuan)) < 1e-9;
  return sign + '¥' + trimZeros(yuan.toFixed(isInt ? 0 : 2));
}

function axisForPositive(maxValue) {
  const safeMax = maxValue > 0 ? maxValue : 100;
  const step = niceStep(safeMax / 4);
  const max = Math.ceil(safeMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(v);
  return { min: 0, max, step, ticks };
}

function axisForSigned(rawMin, rawMax) {
  const lo = Math.min(0, rawMin);
  const hi = Math.max(0, rawMax);
  if (lo === 0 && hi === 0) return { min: -100, max: 100, step: 100, ticks: [-100, 0, 100] };
  const step = niceStep((hi - lo) / 4);
  let min = Math.floor(lo / step) * step;
  let max = Math.ceil(hi / step) * step;
  if (max === min) { max += step; min -= step; }
  const ticks = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(v);
  return { min, max, step, ticks };
}

function axisSvg(ticks, yOf, axisWidth, height) {
  const labels = ticks.map((v) =>
    `<text class="axis-label" x="${axisWidth - 8}" y="${(yOf(v) + 3.2).toFixed(2)}" text-anchor="end">${escapeHTML(formatAxisMoney(v))}</text>`
  ).join('');
  return `<svg class="chart-axis-svg" width="${axisWidth}" height="${height}" viewBox="0 0 ${axisWidth} ${height}" aria-hidden="true">${labels}</svg>`;
}

/** 环形图：用圆环 stroke-dasharray 分段，天然支持 0%`100%。 */
export function buildDonutSVG(parts, size = 200) {
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const r = 78;
  const C = 2 * Math.PI * r;
  let circles = `<circle class="donut-track" cx="100" cy="100" r="${r}" fill="none" stroke-width="24"/>`;
  if (total > 0) {
    const gap = parts.length > 1 ? 1.6 : 0;
    let offset = 0;
    circles = parts.map((p) => {
      const len = (p.value / total) * C;
      const dash = Math.max(len - gap, 0.8);
      const el = `<circle cx="100" cy="100" r="${r}" fill="none" stroke="${p.color}" stroke-width="24" stroke-dasharray="${dash.toFixed(3)} ${(C - dash).toFixed(3)}" stroke-dashoffset="${(-offset).toFixed(3)}" transform="rotate(-90 100 100)"/>`;
      offset += len;
      return el;
    }).join('');
  }
  return `<svg class="chart-svg donut-svg" width="${size}" height="${size}" viewBox="0 0 200 200" role="img" aria-label="分类占比环形图"><title>分类占比环形图</title>${circles}</svg>`;
}

/**
 * 收支趋势 / 净收入柱状图，返回固定左侧纵轴 SVG 与可横向滚动的绘图区 SVG。
 * mode = 'flow'：收入（绿）与支出（红）并列柱；mode = 'net'：单根净收入柱，正数向上、负数向下。
 */
export function buildBarsChart({ buckets, slot = CHART_BASE_SLOT, mode = 'flow', selectedIndex = null, height = CHART_HEIGHT, axisWidth = CHART_AXIS_WIDTH }) {
  const n = buckets.length;
  if (!n) return { axisSvg: '', plotSvg: '', plotWidth: 0, height };
  const H = height;
  const plotW = n * slot;
  const plotH = H - PAD_T - PAD_B;
  const isNet = mode === 'net';
  const nets = buckets.map((b) => (Number.isFinite(b.net) ? b.net : b.income - b.expense));
  let axis;
  if (isNet) {
    axis = axisForSigned(Math.min(0, ...nets), Math.max(0, ...nets));
  } else {
    let maxValue = 0;
    for (const b of buckets) maxValue = Math.max(maxValue, b.income || 0, b.expense || 0);
    axis = axisForPositive(maxValue);
  }
  const yOf = (v) => PAD_T + ((axis.max - v) / (axis.max - axis.min)) * plotH;
  const out = [];
  if (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < n) {
    out.push(`<rect class="chart-highlight" x="${(selectedIndex * slot + 2).toFixed(2)}" y="${PAD_T}" width="${(slot - 4).toFixed(2)}" height="${plotH}" rx="8"/>`);
  }
  for (const v of axis.ticks) {
    const y = yOf(v);
    out.push(`<line class="${v === 0 ? 'zero-line' : 'grid-line'}" x1="0" x2="${plotW}" y1="${y.toFixed(2)}" y2="${y.toFixed(2)}"/>`);
  }
  const zeroY = yOf(0);
  for (let i = 0; i < n; i++) {
    const b = buckets[i];
    const cx = i * slot + slot / 2;
    if (isNet) {
      const value = nets[i];
      if (value === 0) continue;
      const barW = Math.max(3, Math.min(26, slot * 0.46));
      const top = value > 0 ? yOf(value) : zeroY;
      const bottom = value > 0 ? zeroY : yOf(value);
      const h = Math.max(0.8, bottom - top);
      out.push(`<rect x="${(cx - barW / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}" rx="${Math.min(3.5, barW / 2).toFixed(2)}" fill="${value > 0 ? 'var(--income)' : 'var(--expense)'}"><title>${escapeHTML((b.full || b.label) + ' 净收入 ' + formatAxisMoney(value))}</title></rect>`);
    } else {
      const gap = Math.min(5, Math.max(1.5, slot * 0.08));
      const barW = Math.max(1.5, Math.min(18, (slot * 0.58 - gap) / 2));
      const groupW = barW * 2 + gap;
      const x0 = cx - groupW / 2;
      const ih = b.income > 0 ? Math.max(0.8, zeroY - yOf(b.income)) : 0;
      const eh = b.expense > 0 ? Math.max(0.8, zeroY - yOf(b.expense)) : 0;
      if (ih > 0) out.push(`<rect x="${x0.toFixed(2)}" y="${(zeroY - ih).toFixed(2)}" width="${barW.toFixed(2)}" height="${ih.toFixed(2)}" rx="${Math.min(3, barW / 2).toFixed(2)}" fill="var(--income)"><title>${escapeHTML((b.full || b.label) + ' 收入 ' + formatAxisMoney(b.income))}</title></rect>`);
      if (eh > 0) out.push(`<rect x="${(x0 + barW + gap).toFixed(2)}" y="${(zeroY - eh).toFixed(2)}" width="${barW.toFixed(2)}" height="${eh.toFixed(2)}" rx="${Math.min(3, barW / 2).toFixed(2)}" fill="var(--expense)"><title>${escapeHTML((b.full || b.label) + ' 支出 ' + formatAxisMoney(b.expense))}</title></rect>`);
    }
  }
  for (let i = 0; i < n; i++) {
    const cx = i * slot + slot / 2;
    out.push(`<text class="axis-label chart-x-label" x="${cx.toFixed(2)}" y="${H - 10}" text-anchor="middle">${escapeHTML(buckets[i].label)}</text>`);
  }
  for (let i = 0; i < n; i++) {
    out.push(`<rect class="chart-hit" data-chart="bars" data-index="${i}" x="${(i * slot).toFixed(2)}" y="${PAD_T}" width="${slot.toFixed(2)}" height="${plotH}" role="button" tabindex="0" aria-label="${escapeHTML(buckets[i].full || buckets[i].label)}"/>`);
  }
  const plotSvg = `<svg class="chart-svg chart-plot-svg" width="${plotW}" height="${H}" viewBox="0 0 ${plotW} ${H}" role="img" aria-label="${isNet ? '净收入趋势柱状图' : '收支趋势柱状图'}"><title>${isNet ? '净收入趋势柱状图' : '收支趋势柱状图'}</title>${out.join('')}</svg>`;
  return { axisSvg: axisSvg(axis.ticks, yOf, axisWidth, H), plotSvg, plotWidth: plotW, height: H };
}

/**
 * 累计净收入折线图：支持负值，纵轴自动包含负号；返回固定纵轴与可滚动绘图区。
 */
export function buildLineChart({ values, buckets, slot = CHART_BASE_SLOT, selectedIndex = null, height = CHART_HEIGHT, axisWidth = CHART_AXIS_WIDTH }) {
  if (!values || !values.length) return { axisSvg: '', plotSvg: '', plotWidth: 0, height };
  const n = values.length;
  const H = height;
  const plotW = n * slot;
  const plotH = H - PAD_T - PAD_B;
  const rawMax = Math.max(0, ...values);
  const rawMin = Math.min(0, ...values);
  const axis = axisForSigned(rawMin, rawMax);
  const yOf = (v) => PAD_T + ((axis.max - v) / (axis.max - axis.min)) * plotH;
  const out = [];
  const zeroY = yOf(0);
  if (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < n) {
    out.push(`<rect class="chart-highlight" x="${(selectedIndex * slot + 2).toFixed(2)}" y="${PAD_T}" width="${(slot - 4).toFixed(2)}" height="${plotH}" rx="8"/>`);
  }
  for (const v of axis.ticks) {
    const y = yOf(v);
    out.push(`<line class="${v === 0 ? 'zero-line' : 'grid-line'}" x1="0" x2="${plotW}" y1="${y.toFixed(2)}" y2="${y.toFixed(2)}"/>`);
  }
  const pts = values.map((v, i) => [i * slot + slot / 2, yOf(v)]);
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ');
  const zeroStr = zeroY.toFixed(2);
  const areaPath = `${linePath} L${pts[pts.length - 1][0].toFixed(2)} ${zeroStr} L${pts[0][0].toFixed(2)} ${zeroStr} Z`;
  out.push(`<path class="line-area" d="${areaPath}"/>`);
  out.push(`<path class="line-path" d="${linePath}"/>`);
  if (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < n) {
    const [sx, sy] = pts[selectedIndex];
    out.push(`<line class="chart-guide" x1="${sx.toFixed(2)}" x2="${sx.toFixed(2)}" y1="${PAD_T}" y2="${(PAD_T + plotH).toFixed(2)}"/>`);
    out.push(`<circle class="line-dot" cx="${sx.toFixed(2)}" cy="${sy.toFixed(2)}" r="4.6"/>`);
  }
  for (let i = 0; i < n; i++) {
    const cx = i * slot + slot / 2;
    out.push(`<text class="axis-label chart-x-label" x="${cx.toFixed(2)}" y="${H - 10}" text-anchor="middle">${escapeHTML(buckets[i].label)}</text>`);
  }
  for (let i = 0; i < n; i++) {
    out.push(`<rect class="chart-hit" data-chart="line" data-index="${i}" x="${(i * slot).toFixed(2)}" y="${PAD_T}" width="${slot.toFixed(2)}" height="${plotH}" role="button" tabindex="0" aria-label="${escapeHTML(buckets[i].full || buckets[i].label)}"/>`);
  }
  const plotSvg = `<svg class="chart-svg chart-plot-svg" width="${plotW}" height="${H}" viewBox="0 0 ${plotW} ${H}" role="img" aria-label="累计净收入折线图"><title>累计净收入折线图</title>${out.join('')}</svg>`;
  return { axisSvg: axisSvg(axis.ticks, yOf, axisWidth, H), plotSvg, plotWidth: plotW, height: H };
}

/**
 * 收入/支出双折线图：flow 口径下分别绘制每期收入与支出的正值金额（绝对值）。
 * 收入线为绿色 var(--income)，支出线为红色 var(--expense)，共用非负纵轴；返回固定纵轴与可滚动绘图区。
 */
export function buildFlowLineChart({ buckets, slot = CHART_BASE_SLOT, selectedIndex = null, height = CHART_HEIGHT, axisWidth = CHART_AXIS_WIDTH }) {
  if (!buckets || !buckets.length) return { axisSvg: '', plotSvg: '', plotWidth: 0, height };
  const n = buckets.length;
  const H = height;
  const plotW = n * slot;
  const plotH = H - PAD_T - PAD_B;
  const incomes = buckets.map((b) => Math.max(0, Number(b.income) || 0));
  const expenses = buckets.map((b) => Math.max(0, Number(b.expense) || 0));
  const rawMax = Math.max(0, ...incomes, ...expenses);
  const axis = axisForPositive(rawMax);
  const yOf = (v) => PAD_T + ((axis.max - v) / (axis.max - axis.min)) * plotH;
  const out = [];
  if (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < n) {
    out.push('<rect class="chart-highlight" x="' + (selectedIndex * slot + 2).toFixed(2) + '" y="' + PAD_T + '" width="' + (slot - 4).toFixed(2) + '" height="' + plotH + '" rx="8"/>');
  }
  for (const v of axis.ticks) {
    const y = yOf(v);
    out.push('<line class="' + (v === 0 ? 'zero-line' : 'grid-line') + '" x1="0" x2="' + plotW + '" y1="' + y.toFixed(2) + '" y2="' + y.toFixed(2) + '"/>');
  }
  const series = [
    { key: 'income', label: '收入', values: incomes },
    { key: 'expense', label: '支出', values: expenses },
  ];
  // 先画收入绿线，再画支出红线；零值也保留在路径中，保证每个日期或月份都有对应点。
  for (const s of series) {
    const pts = s.values.map((v, i) => [i * slot + slot / 2, yOf(v)]);
    const d = pts.map((p, i) => (i === 0 ? 'M' : 'L') + p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' ');
    out.push('<path class="line-path line-' + s.key + '" data-series="' + s.key + '" fill="none" d="' + d + '"/>');
    for (let i = 0; i < n; i++) {
      if (s.values[i] > 0) out.push('<circle class="line-point point-' + s.key + '" data-series="' + s.key + '" data-index="' + i + '" cx="' + pts[i][0].toFixed(2) + '" cy="' + pts[i][1].toFixed(2) + '" r="3.4"/>');
    }
  }
  if (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < n) {
    const sx = selectedIndex * slot + slot / 2;
    out.push('<line class="chart-guide" x1="' + sx.toFixed(2) + '" x2="' + sx.toFixed(2) + '" y1="' + PAD_T + '" y2="' + (PAD_T + plotH).toFixed(2) + '"/>');
    for (const s of series) {
      const sy = yOf(s.values[selectedIndex]);
      out.push('<circle class="line-dot line-dot-' + s.key + '" data-series="' + s.key + '" cx="' + sx.toFixed(2) + '" cy="' + sy.toFixed(2) + '" r="4.6"/>');
    }
  }
  for (let i = 0; i < n; i++) {
    const cx = i * slot + slot / 2;
    out.push('<text class="axis-label chart-x-label" x="' + cx.toFixed(2) + '" y="' + (H - 10) + '" text-anchor="middle">' + escapeHTML(buckets[i].label) + '</text>');
  }
  for (let i = 0; i < n; i++) {
    out.push('<rect class="chart-hit" data-chart="line" data-index="' + i + '" x="' + (i * slot).toFixed(2) + '" y="' + PAD_T + '" width="' + slot.toFixed(2) + '" height="' + plotH + '" role="button" tabindex="0" aria-label="' + escapeHTML(buckets[i].full || buckets[i].label) + '"/>');
  }
  const plotSvg = '<svg class="chart-svg chart-plot-svg" width="' + plotW + '" height="' + H + '" viewBox="0 0 ' + plotW + ' ' + H + '" role="img" aria-label="收入与支出折线图"><title>收入与支出折线图</title>' + out.join('') + '</svg>';
  return { axisSvg: axisSvg(axis.ticks, yOf, axisWidth, H), plotSvg, plotWidth: plotW, height: H };
}
