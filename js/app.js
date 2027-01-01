import {
  APP_VERSION, CATEGORY_ICONS, ACCOUNT_ICONS, COLORS,
  createDefaultSettings, createDefaultCategories, createDefaultAccounts,
} from './defaults.js';
import {
  initDB, loadAllData, putTransaction, deleteTransaction as dbDeleteTransaction,
  putCategory, deleteCategory as dbDeleteCategory, putAccount, deleteAccount as dbDeleteAccount,
  saveSettings as dbSaveSettings, replaceAllData, putMany, getAsset, putAsset, deleteAsset,
  clearAllTransactions, resetDatabase,
} from './db.js';
import { icon, ICON_LABELS } from './icons.js';
import {
  escapeHTML, uid, formatMoney, formatNumber, parseAmount, centsToInput,
  startOfMonth, endOfMonth, startOfYear, endOfYear, startOfWeek, startOfDay, endOfDay,
  addDays, addMonths, daysInMonth, daysBetweenInclusive, formatDateISO, formatTimeHM,
  formatDayCN, formatDateTimeCN, formatMonthCN, weekdayCN, combineDateTime, parseDateOnly,
} from './utils.js';
import { buildBackup, validateBackup, buildCSV, analyzeCSVImport, CSV_HEADERS, REQUIRED_CSV_HEADERS } from './io.js';
import {
  buildDonutSVG, buildBarsChart, buildLineChart, buildFlowLineChart, CHART_BASE_SLOT, CHART_HEIGHT, CHART_AXIS_WIDTH,
} from './charts.js';

const appEl = document.getElementById('app');
const layerEl = document.getElementById('layer-root');
const pickerEl = document.getElementById('picker-root');
const dialogEl = document.getElementById('dialog-root');
const toastEl = document.getElementById('toast');
const updateBannerEl = document.getElementById('update-banner');
const fileInputEl = document.getElementById('import-file');
const backgroundFileEl = document.getElementById('background-file');
const themeMeta = document.querySelector('meta[name="theme-color"]');

const FALLBACK_CAT = { id: '', name: '未分类', type: 'expense', icon: 'other', color: '#8C8678', archived: false };
const FALLBACK_ACC = { id: '', name: '未知账户', kind: 'other', parentId: null };
const CHART_MIN_ZOOM = 0.5;
const CHART_MAX_ZOOM = 2.5;
const CHART_ZOOM_STEP = 1.25;
// 图表横向滑动的惯性：速度单位 px/ms，指数摩擦衰减。
const CHART_INERTIA_MAX_VELOCITY = 3.2;
const CHART_INERTIA_MIN_VELOCITY = 0.06;
const CHART_INERTIA_STOP_VELOCITY = 0.018;
const CHART_INERTIA_FRICTION = 0.0052;

const DEFAULT_FILTERS = () => ({ q: '', type: 'all', categoryId: 'all', accountId: 'all', dateFrom: '', dateTo: '', recordedFrom: '', recordedTo: '' });
const DEFAULT_ANALYSIS_FILTERS = () => ({ categoryId: 'all', accountId: 'all', dateFrom: '', dateTo: '', recordedFrom: '', recordedTo: '' });

const state = {
  transactions: [],
  categories: [],
  accounts: [],
  settings: createDefaultSettings(),
  view: 'ledger',
  ledgerMonth: startOfMonth(new Date()),
  filters: DEFAULT_FILTERS(),
  chartsPeriod: 'month',
  chartsView: 'flow',
  chartsType: 'expense',
  chartFilters: DEFAULT_ANALYSIS_FILTERS(),
  chartPick: { bars: null, line: null },
  chartZoom: 1,
  chartResetScroll: false,
  statsMode: 'month',
  statsAnchor: new Date(),
  statsView: 'flow',
  statsType: 'expense',
  statsFilters: DEFAULT_ANALYSIS_FILTERS(),
  statsCustom: { start: formatDateISO(startOfMonth(new Date())), end: formatDateISO(new Date()) },
  layer: null,
  picker: null,
  dialog: null,
  storage: { supported: false, persisted: false, usage: null },
  standalone: false,
  shareSupported: false,
  hadController: false,
  background: null,
};

let catMap = new Map();
let accMap = new Map();
let toastTimer = null;
let chartResizeTimer = null;
const chartTouches = new Map();
let chartDrag = null;
let chartPinch = null;
let chartMomentum = null;

/* ---------- 基础工具 ---------- */

function esc(value) { return escapeHTML(value); }
function isHexColor(value) { return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value); }
function safeColor(value) { return isHexColor(value) ? value : '#8C8678'; }

function rebuildLookups() {
  catMap = new Map(state.categories.map((c) => [c.id, c]));
  accMap = new Map(state.accounts.map((a) => [a.id, a]));
}

function normalizeAccounts(list) {
  const ids = new Set(list.map((a) => a.id));
  const cleaned = list.map((a) => ({ ...a, parentId: a.parentId && ids.has(a.parentId) && a.parentId !== a.id ? a.parentId : null }));
  const byId = new Map(cleaned.map((a) => [a.id, a]));
  for (const a of cleaned) {
    if (a.parentId && byId.get(a.parentId).parentId) a.parentId = null;
  }
  return cleaned;
}

async function reloadState() {
  const data = await loadAllData();
  state.transactions = data.transactions.map((t) => ({ ...t, note: t.note || '', createdAt: Number.isFinite(t.createdAt) ? t.createdAt : t.time }));
  state.categories = data.categories;
  state.accounts = normalizeAccounts(data.accounts);
  state.settings = data.settings;
  rebuildLookups();
}

function currency() { return state.settings.currency || '¥'; }
function fmt(cents, opts = {}) { return formatMoney(cents, { symbol: currency(), ...opts }); }
function fmtSignedValue(cents) { return cents > 0 ? fmt(cents, { sign: true }) : fmt(cents); }
function moneyClass(cents) { return cents > 0 ? 'income-text' : cents < 0 ? 'expense-text' : ''; }
function catById(id) { return catMap.get(id) || FALLBACK_CAT; }
function accById(id) { return accMap.get(id) || FALLBACK_ACC; }
function sortByOrder(a, b) { return (a.order - b.order) || String(a.name).localeCompare(String(b.name), 'zh-CN'); }
function categoriesOfType(type, includeArchived = false) {
  return state.categories.filter((c) => c.type === type && (includeArchived || !c.archived)).sort(sortByOrder);
}
function accountsSorted() { return [...state.accounts].sort(sortByOrder); }
function parentAccounts() { return accountsSorted().filter((a) => !a.parentId); }
function childrenOf(parentId) { return accountsSorted().filter((a) => a.parentId === parentId); }
function accountTree() {
  return parentAccounts().map((p) => ({ account: p, children: childrenOf(p.id) }));
}
function accountDisplayName(a) {
  if (!a) return '未知账户';
  if (a.parentId) { const p = accMap.get(a.parentId); if (p) return p.name + ' / ' + a.name; }
  return a.name;
}
function accountFilterSet(filterId) {
  if (filterId === 'all') return null;
  const set = new Set([filterId]);
  for (const a of state.accounts) if (a.parentId === filterId) set.add(a.id);
  return set;
}
function txInRange(txs, start, end) {
  const a = start.getTime ? start.getTime() : start;
  const b = end.getTime ? end.getTime() : end;
  return txs.filter((t) => t.time >= a && t.time <= b);
}
function sumType(txs, type) { return txs.reduce((sum, t) => sum + (t.type === type ? t.amount : 0), 0); }
function txRecordedAt(tx) { return Number.isFinite(tx.createdAt) ? tx.createdAt : tx.time; }
function formatRecordMinute(ts) {
  const d = new Date(ts);
  return formatDateISO(d) + ' ' + formatTimeHM(d);
}
/** 累计结余：从账本开始到 endMs（含）的全部收入减支出；调用方决定是否先按统计筛选。 */
function cumulativeBalance(txs, endMs) {
  let total = 0;
  for (const tx of txs) {
    if (tx.time > endMs) continue;
    total += tx.type === 'income' ? tx.amount : -tx.amount;
  }
  return total;
}

function showToast(message, duration = 2300) {
  if (!toastEl) return;
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), duration);
}

function syncModalState() {
  document.body.classList.toggle('modal-open', !!(state.layer || state.dialog || state.picker));
}

/* ---------- 主题、存储与离线 ---------- */

function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme() {
  const pref = state.settings.theme || 'system';
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  if (themeMeta) themeMeta.setAttribute('content', resolved === 'dark' ? '#0E151E' : '#F2F5F9');
  try {
    if (pref === 'system') localStorage.removeItem('jizhang.theme');
    else localStorage.setItem('jizhang.theme', pref);
  } catch (e) { /* 忽略 */ }
}

function revokeBackgroundUrl() {
  if (state.background && state.background.url) {
    try { URL.revokeObjectURL(state.background.url); } catch (e) { /* 忽略 */ }
  }
}

function applyBackground() {
  const root = document.documentElement;
  if (state.background && state.background.url) {
    root.classList.add('has-bg');
    root.style.setProperty('--app-bg', 'url("' + state.background.url + '")');
  } else {
    root.classList.remove('has-bg');
    root.style.removeProperty('--app-bg');
  }
}

async function loadBackground() {
  let rec = null;
  try { rec = await getAsset('background'); } catch (err) { console.warn('读取背景图片失败', err); }
  revokeBackgroundUrl();
  if (rec && rec.blob) state.background = { ...rec, url: URL.createObjectURL(rec.blob) };
  else state.background = null;
  applyBackground();
}

function detectShareSupport() {
  try {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function' || typeof File !== 'function') return false;
    const probe = new File(['{}'], 'probe.json', { type: 'application/json' });
    return navigator.canShare({ files: [probe] });
  } catch (e) { return false; }
}

async function refreshStorageInfo(tryPersist = false) {
  if (!navigator.storage || typeof navigator.storage.persisted !== 'function') {
    state.storage = { supported: false, persisted: false, usage: null };
    return;
  }
  try {
    let persisted = await navigator.storage.persisted();
    if (!persisted && tryPersist && typeof navigator.storage.persist === 'function') {
      try { persisted = await navigator.storage.persist(); } catch (e) { /* 未授权不阻断 */ }
    }
    let usage = null;
    if (typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        if (Number.isFinite(est.usage)) usage = est.usage;
      } catch (e) { /* 忽略 */ }
    }
    state.storage = { supported: true, persisted: !!persisted, usage };
  } catch (e) {
    state.storage = { supported: false, persisted: false, usage: null };
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try { if (new URLSearchParams(location.search).get('e2e') === '1') return; } catch (e) { /* 忽略 */ }
  state.hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (state.hadController) { if (updateBannerEl) updateBannerEl.hidden = false; }
    state.hadController = true;
  });
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service Worker 注册失败', err));
}

/* ---------- 提醒与比较文案 ---------- */

function shouldRemindBackup() {
  if (!state.settings.backupReminder) return false;
  if (!state.transactions.length) return false;
  const last = state.settings.lastBackupAt;
  if (!last) return true;
  return Date.now() - last > (state.settings.backupReminderDays || 7) * 86400000;
}

function deltaText(cur, prev) {
  if (prev === 0) return cur === 0 ? '与上期持平' : '上期无数据';
  const pct = ((cur - prev) / prev) * 100;
  if (Math.abs(pct) < 0.05) return '与上期持平';
  return '较上期 ' + (pct > 0 ? '+' : '-') + Math.abs(pct).toFixed(1) + '%';
}

function deltaNetText(cur, prev) {
  const diff = cur - prev;
  if (diff === 0) return '与上期持平';
  return '较上期 ' + (diff > 0 ? '+' : '-') + fmt(Math.abs(diff));
}

/* ---------- 筛选 ---------- */

function txPassesAnalysisFilters(tx, f, accountSet = null) {
  if (f.categoryId !== 'all' && tx.categoryId !== f.categoryId) return false;
  if (f.accountId !== 'all') {
    const allowed = accountSet || accountFilterSet(f.accountId);
    if (!allowed.has(tx.accountId)) return false;
  }
  if (f.dateFrom || f.dateTo) {
    const day = formatDateISO(new Date(tx.time));
    if (f.dateFrom && day < f.dateFrom) return false;
    if (f.dateTo && day > f.dateTo) return false;
  }
  if (f.recordedFrom || f.recordedTo) {
    const day = formatDateISO(new Date(txRecordedAt(tx)));
    if (f.recordedFrom && day < f.recordedFrom) return false;
    if (f.recordedTo && day > f.recordedTo) return false;
  }
  return true;
}

function filterByAnalysis(txs, f) {
  const set = f.accountId !== 'all' ? accountFilterSet(f.accountId) : null;
  return txs.filter((tx) => txPassesAnalysisFilters(tx, f, set));
}

function countAnalysisFilters(f) {
  return (f.categoryId !== 'all' ? 1 : 0) + (f.accountId !== 'all' ? 1 : 0) + ((f.dateFrom || f.dateTo) ? 1 : 0) + ((f.recordedFrom || f.recordedTo) ? 1 : 0);
}

function activeFilterCount() {
  const f = state.filters;
  return countAnalysisFilters(f) + (f.type !== 'all' ? 1 : 0);
}

function dateRangeText(from, to) {
  if (from && to) return from === to ? from : from + ' 至 ' + to;
  if (from) return from + ' 起';
  if (to) return '截至 ' + to;
  return '';
}

function activeFilterSummary() {
  const f = state.filters;
  const parts = [];
  if (f.type !== 'all') parts.push(f.type === 'expense' ? '支出' : '收入');
  if (f.categoryId !== 'all') { const c = catMap.get(f.categoryId); if (c) parts.push(c.name); }
  if (f.accountId !== 'all') { const a = accMap.get(f.accountId); if (a) parts.push(a.name); }
  const d = dateRangeText(f.dateFrom, f.dateTo);
  if (d) parts.push('记账日期 ' + d);
  const r = dateRangeText(f.recordedFrom, f.recordedTo);
  if (r) parts.push('记录日期 ' + r);
  return parts.join(' · ');
}

/* ---------- 视图渲染入口 ---------- */

function renderView({ preserveScroll = false } = {}) {
  cancelChartMomentum();
  const y = window.scrollY || 0;
  let chartRatios = null;
  if (state.view === 'charts' && appEl.querySelector('.chart-scroller')) {
    chartRatios = state.chartResetScroll ? null : captureChartScroll();
  }
  state.chartResetScroll = false;
  let html = '';
  if (state.view === 'charts') html = viewCharts();
  else if (state.view === 'stats') html = viewStats();
  else if (state.view === 'settings') html = viewSettings();
  else html = viewLedger();
  appEl.innerHTML = `<main class="view" id="main-view">` + html + `</main>` + tabbarHtml();
  if (state.view === 'charts') drawCharts({ ratios: chartRatios, fresh: true });
  if (preserveScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
}

function tabbarHtml() {
  const items = [
    ['ledger', '明细', 'ledger'],
    ['charts', '图表', 'charts'],
    ['stats', '统计', 'stats'],
    ['settings', '设置', 'settings'],
  ];
  const tab = ([view, label, ic]) => {
    const active = state.view === view;
    return `<button type="button" class="tab${active ? ' active' : ''}" data-action="go-view" data-view="${view}"${active ? ' aria-current="page"' : ''}>${icon(ic, 23)}<span class="tab-label">${label}</span></button>`;
  };
  return `<nav class="tabbar" aria-label="主导航">` + tab(items[0]) + tab(items[1]) +
    `<button type="button" class="tab tab-add" data-action="add-tx" aria-label="记一笔"><span class="tab-add-circle">${icon('plus', 25)}</span><span class="tab-label">记一笔</span></button>` +
    tab(items[2]) + tab(items[3]) + `</nav>`;
}
/* ---------- 明细页 ---------- */

function monthlyTransactions(month = state.ledgerMonth) {
  const y = month.getFullYear();
  const m = month.getMonth();
  return state.transactions.filter((t) => {
    const d = new Date(t.time);
    return d.getFullYear() === y && d.getMonth() === m;
  });
}

function countedDaysForMonth(month, now = new Date()) {
  const target = startOfMonth(month).getTime();
  const current = startOfMonth(now).getTime();
  if (target === current) return now.getDate();
  return daysInMonth(month.getFullYear(), month.getMonth());
}

function viewLedger() {
  const now = new Date();
  const month = state.ledgerMonth;
  const all = monthlyTransactions(month);
  const income = sumType(all, 'income');
  const expense = sumType(all, 'expense');
  const balance = income - expense;
  const monthEnd = endOfMonth(month).getTime();
  const runningBalance = cumulativeBalance(state.transactions, monthEnd);
  const avgExpense = Math.round(expense / Math.max(1, countedDaysForMonth(month, now)));
  const isCurrent = month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth();
  const nextDisabled = month.getTime() >= startOfMonth(now).getTime();
  const count = activeFilterCount();
  const reminder = shouldRemindBackup();
  const remindText = state.settings.lastBackupAt
    ? '距离上次备份已超过 ' + (state.settings.backupReminderDays || 7) + ' 天'
    : '还没有做过完整备份';
  const heroClass = balance > 0 ? ' income-text' : balance < 0 ? ' expense-text' : '';
  const heroSign = balance < 0 ? '-' : '';
  return `<header class="home-head">
    <h1 class="page-title">明细</h1>
    <div class="month-nav" role="group" aria-label="选择月份">
      <button type="button" class="icon-btn" data-action="prev-month" aria-label="上个月">${icon('chevron-left', 20)}</button>
      <span class="month-label" aria-live="polite">${month.getFullYear()}年${month.getMonth() + 1}月</span>
      <button type="button" class="icon-btn" data-action="next-month" aria-label="下个月"${nextDisabled ? ' disabled' : ''}>${icon('chevron-right', 20)}</button>
      ${isCurrent ? '' : `<button type="button" class="text-btn month-reset" data-action="this-month">本月</button>`}
    </div>
  </header>
  <section class="summary" aria-label="当月收支概览">
    <div class="summary-label">净收入</div>
    <div class="hero-amount${heroClass}"><span class="hero-symbol">${heroSign}${esc(currency())}</span>${formatNumber(Math.abs(balance))}</div>
    <div class="summary-meta four">
      <div><span>收入</span><b class="income-text">${fmt(income)}</b></div>
      <div><span>支出</span><b class="expense-text">${fmt(expense)}</b></div>
      <div><span>结余</span><b class="${moneyClass(runningBalance)}">${fmt(runningBalance)}</b></div>
      <div><span>日均支出</span><b class="expense-text">${fmt(avgExpense)}</b></div>
    </div>
  </section>
  ${reminder ? `<div class="notice">${icon('shield', 16)}<span>${remindText}</span><button type="button" class="notice-btn" data-action="go-view" data-view="settings">去备份</button></div>` : ''}
  <div class="ledger-tools">
    <label class="search-box">
      ${icon('search', 18)}
      <input id="search-input" type="search" placeholder="搜索备注、分类或账户" value="${esc(state.filters.q)}" autocomplete="off" enterkeyhint="search" aria-label="搜索记录">
    </label>
    <button type="button" class="filter-btn${count ? ' has-filter' : ''}" data-action="filter-open" data-target="ledger" aria-label="筛选${count ? '，已选 ' + count + ' 项' : ''}">
      ${icon('filter', 19)}${count ? `<span class="filter-count">${count}</span>` : ''}
    </button>
  </div>
  <div id="ledger-content">${ledgerContentHtml(all)}</div>`;
}

function filteredSorted(txs) {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const accountSet = f.accountId !== 'all' ? accountFilterSet(f.accountId) : null;
  const list = txs.filter((t) => {
    if (f.type !== 'all' && t.type !== f.type) return false;
    if (!txPassesAnalysisFilters(t, f, accountSet)) return false;
    if (q) {
      const hay = (String(t.note || '') + ' ' + catById(t.categoryId).name + ' ' + accountDisplayName(accById(t.accountId))).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return list.sort((a, b) => (b.time - a.time) || (b.createdAt - a.createdAt));
}

function ledgerContentHtml(monthTxs) {
  const list = filteredSorted(monthTxs);
  const count = activeFilterCount();
  const search = state.filters.q.trim();
  const summaryBits = [];
  if (count) { const s = activeFilterSummary(); if (s) summaryBits.push(s); }
  if (search) summaryBits.push('搜索“' + search + '”');
  const filterBar = summaryBits.length
    ? `<div class="filter-summary"><span>已筛选：${esc(summaryBits.filter(Boolean).join('，'))}</span><button type="button" class="text-btn" data-action="clear-filters">清除</button></div>`
    : '';

  if (!list.length) {
    if (!monthTxs.length) {
      return filterBar + `<div class="empty">
        <span class="empty-art">${icon('receipt', 27)}</span>
        <p class="empty-title">这个月还没有记录</p>
        <button type="button" class="btn btn-primary" data-action="add-tx">记一笔</button>
      </div>`;
    }
    return filterBar + `<div class="empty">
      <span class="empty-art">${icon('search', 26)}</span>
      <p class="empty-title">没有符合条件的记录</p>
      <button type="button" class="btn btn-outline" data-action="clear-filters">清除筛选</button>
    </div>`;
  }

  const groups = [];
  const index = new Map();
  for (const tx of list) {
    const key = formatDateISO(new Date(tx.time));
    let group = index.get(key);
    if (!group) { group = { key, txs: [], expense: 0, income: 0 }; index.set(key, group); groups.push(group); }
    group.txs.push(tx);
    if (tx.type === 'income') group.income += tx.amount; else group.expense += tx.amount;
  }

  const groupsHtml = groups.map((group) => {
    const d = new Date(group.txs[0].time);
    const bits = [];
    if (group.expense > 0) bits.push(`<span class="expense-text">支 ${fmt(group.expense)}</span>`);
    if (group.income > 0) bits.push(`<span class="income-text">收 ${fmt(group.income)}</span>`);
    const rows = group.txs.map((tx) => {
      const c = catById(tx.categoryId);
      const a = accById(tx.accountId);
      const sign = tx.type === 'income' ? 1 : -1;
      const sub = esc(accountDisplayName(a)) + (tx.note ? ' · ' + esc(tx.note) : '');
      const color = safeColor(c.color);
      const amountClass = tx.type === 'income' ? 'income-text' : 'expense-text';
      return `<button type="button" class="tx-row" data-action="edit-tx" data-id="${esc(tx.id)}">
        <span class="cat-tile" style="color:${color};background:${color}1f">${icon(c.icon, 20)}</span>
        <span class="tx-main"><span class="tx-title">${esc(c.name)}</span><span class="tx-sub">${sub}</span></span>
        <span class="tx-amount ${amountClass}">${fmt(sign * tx.amount, { sign: true })}</span>
      </button>`;
    }).join('');
    return `<section class="day-group">
      <div class="day-head"><span class="day-title">${d.getMonth() + 1}月${d.getDate()}日<em>${weekdayCN(d)}</em></span><span class="day-total">${bits.join(' · ')}</span></div>
      <div class="tx-list">${rows}</div>
    </section>`;
  }).join('');

  return filterBar + groupsHtml;
}

function updateLedgerContent() {
  const host = document.getElementById('ledger-content');
  if (!host) return;
  host.innerHTML = ledgerContentHtml(monthlyTransactions());
}
/* ---------- 图表页 ---------- */

function getChartData() {
  const now = new Date();
  const period = state.chartsPeriod;
  const base = filterByAnalysis(state.transactions, state.chartFilters);
  let buckets;
  let periodLabel;
  let unit;
  const y = now.getFullYear();
  const m = now.getMonth();
  if (period === 'year') {
    unit = 'month';
    periodLabel = y + '年';
    buckets = Array.from({ length: 12 }, (_, i) => ({ label: (i + 1) + '月', full: y + '年' + (i + 1) + '月', income: 0, expense: 0, net: 0 }));
    for (const tx of base) {
      const d = new Date(tx.time);
      if (d.getFullYear() !== y) continue;
      buckets[d.getMonth()][tx.type] += tx.amount;
    }
  } else {
    unit = 'day';
    periodLabel = y + '年' + (m + 1) + '月';
    const n = daysInMonth(y, m);
    buckets = Array.from({ length: n }, (_, i) => ({ label: String(i + 1), full: (m + 1) + '月' + (i + 1) + '日', income: 0, expense: 0, net: 0 }));
    for (const tx of base) {
      const d = new Date(tx.time);
      if (d.getFullYear() !== y || d.getMonth() !== m) continue;
      buckets[d.getDate() - 1][tx.type] += tx.amount;
    }
  }
  let running = 0;
  let count = 0;
  let totalIncome = 0;
  let totalExpense = 0;
  for (const b of buckets) {
    b.net = b.income - b.expense;
    running += b.net;
    b.cumulative = running;
    totalIncome += b.income;
    totalExpense += b.expense;
    if (b.income || b.expense) count++;
  }
  const type = state.chartsType;
  const totals = new Map();
  let total = 0;
  for (const tx of base) {
    if (tx.type !== type) continue;
    const d = new Date(tx.time);
    const inPeriod = period === 'year' ? d.getFullYear() === y : (d.getFullYear() === y && d.getMonth() === m);
    if (!inPeriod) continue;
    totals.set(tx.categoryId, (totals.get(tx.categoryId) || 0) + tx.amount);
    total += tx.amount;
  }
  const parts = [...totals.entries()].map(([id, value]) => {
    const c = catById(id);
    return { id, name: c.name, color: safeColor(c.color), value };
  }).sort((a, b) => b.value - a.value);
  return {
    buckets, periodLabel, unit, parts, total, totalIncome, totalExpense, net: totalIncome - totalExpense,
    periodTxCount: count, type, typeLabel: type === 'income' ? '收入' : '支出',
  };
}

function barReadout(data, index) {
  if (!Number.isInteger(index) || index < 0 || index >= data.buckets.length) {
    return '点按柱形查看' + (data.unit === 'day' ? '当日' : '当月') + (state.chartsView === 'net' ? '净收入' : '收支');
  }
  const b = data.buckets[index];
  if (state.chartsView === 'net') {
    return esc(b.full) + ' · 净收入 <span class="' + moneyClass(b.net) + '">' + fmtSignedValue(b.net) + '</span>';
  }
  return esc(b.full) + ' · 收入 <span class="income-text">' + fmt(b.income) + '</span> · 支出 <span class="expense-text">' + fmt(b.expense) + '</span>';
}

function lineReadout(data, index) {
  const isNet = state.chartsView === 'net';
  if (!Number.isInteger(index) || index < 0 || index >= data.buckets.length) {
    return isNet ? '点按折线查看累计净收入' : '点按折线查看' + (data.unit === 'day' ? '当日' : '当月') + '收入与支出';
  }
  const b = data.buckets[index];
  if (isNet) return esc(b.full) + ' · 累计净收入 <span class="' + moneyClass(b.cumulative) + '">' + fmtSignedValue(b.cumulative) + '</span>';
  return esc(b.full) + ' · 收入 <span class="income-text">' + fmt(b.income) + '</span> · 支出 <span class="expense-text">' + fmt(b.expense) + '</span>';
}

function chartZoomBarHtml() {
  return `<div class="chart-zoombar" role="group" aria-label="图表时间轴缩放">
    <span class="zoombar-label">时间轴缩放</span>
    <button type="button" class="icon-btn" data-action="chart-zoom-out" aria-label="缩小时间轴">${icon('minus', 18)}</button>
    <span class="zoom-value" id="chart-zoom-label">${Math.round(state.chartZoom * 100)}%</span>
    <button type="button" class="icon-btn" data-action="chart-zoom-in" aria-label="放大时间轴">${icon('plus', 18)}</button>
    <button type="button" class="text-btn" data-action="chart-zoom-reset">还原</button>
  </div>
  <p class="zoom-hint">在图表上双指捏合，或按住 Ctrl 滚轮缩放；左右滑动或轻扫可带惯性查看每个日期。</p>`;
}

function viewCharts() {
  const data = getChartData();
  const period = state.chartsPeriod;
  const view = state.chartsView === 'net' ? 'net' : 'flow';
  const type = state.chartsType;
  const filterCount = countAnalysisFilters(state.chartFilters);
  const filterBtn = `<button type="button" class="filter-btn${filterCount ? ' has-filter' : ''}" data-action="open-analysis-filter" data-target="charts" aria-label="筛选图表${filterCount ? '，已选 ' + filterCount + ' 项' : ''}">${icon('filter', 19)}${filterCount ? `<span class="filter-count">${filterCount}</span>` : ''}</button>`;

  let topCard;
  if (view === 'net') {
    topCard = `<section class="card" aria-label="净收入摘要">
      <div class="card-head"><h2>净收入摘要</h2><span class="card-note">${data.periodLabel}</span></div>
      <div class="net-summary">
        <div class="net-main"><span>净收入</span><b class="${moneyClass(data.net)}">${fmtSignedValue(data.net)}</b></div>
        <div class="net-sub">
          <div><span>总收入</span><b class="income-text">${fmt(data.totalIncome)}</b></div>
          <div><span>总支出</span><b class="expense-text">${fmt(data.totalExpense)}</b></div>
        </div>
      </div>
    </section>`;
  } else {
    const centerText = data.total > 0 ? fmt(data.total) : '—';
    const centerSize = centerText.length > 12 ? 13 : centerText.length > 9 ? 16 : 19;
    const amountClass = data.total > 0 ? (type === 'expense' ? 'expense-text' : 'income-text') : '';
    const legend = data.parts.length
      ? `<ul class="legend">${data.parts.map((p) => {
          const pct = data.total > 0 ? (p.value / data.total) * 100 : 0;
          const pctLabel = pct > 0 && pct < 0.1 ? '<0.1%' : pct.toFixed(1) + '%';
          return `<li><span class="legend-dot" style="background:${esc(p.color)}"></span><span class="legend-name">${esc(p.name)}</span><span class="legend-pct">${pctLabel}</span><span class="legend-amount ${type === 'expense' ? 'expense-text' : 'income-text'}">${fmt(p.value)}</span></li>`;
        }).join('')}</ul>`
      : `<p class="chart-empty-text">${data.periodLabel}没有${data.typeLabel}记录</p>`;
    topCard = `<section class="card" aria-label="分类占比">
      <div class="card-head">
        <h2>分类占比</h2>
        <div class="segmented small" role="group" aria-label="收支类型">
          <button type="button" class="${type === 'expense' ? 'active' : ''}" data-action="charts-type" data-type="expense" aria-pressed="${type === 'expense'}">支出</button>
          <button type="button" class="${type === 'income' ? 'active' : ''}" data-action="charts-type" data-type="income" aria-pressed="${type === 'income'}">收入</button>
        </div>
      </div>
      <div class="donut-area">
        <div class="donut-wrap">
          ${buildDonutSVG(data.parts, 200)}
          <div class="donut-center"><span>${data.typeLabel}合计</span><b class="${amountClass}" style="font-size:${centerSize}px">${centerText}</b></div>
        </div>
      </div>
      ${legend}
    </section>`;
  }

  const isNet = view === 'net';
  const barLegend = isNet
    ? `<span><i class="dot-income"></i>净收入为正</span><span><i class="dot-expense"></i>净收入为负</span>`
    : `<span><i class="dot-income"></i>收入</span><span><i class="dot-expense"></i>支出</span>`;

  return `<header class="page-head"><h1 class="page-title">图表</h1></header>
  <div class="charts-controls">
    <div class="segmented" role="group" aria-label="图表时间范围">
      <button type="button" class="${period === 'month' ? 'active' : ''}" data-action="charts-period" data-period="month" aria-pressed="${period === 'month'}">本月</button>
      <button type="button" class="${period === 'year' ? 'active' : ''}" data-action="charts-period" data-period="year" aria-pressed="${period === 'year'}">本年</button>
    </div>
    <div class="segmented charts-mode-select" role="group" aria-label="图表口径">
      <button type="button" class="${view === 'flow' ? 'active' : ''}" data-action="charts-view" data-view="flow" aria-pressed="${view === 'flow'}">支出/收入</button>
      <button type="button" class="${isNet ? 'active' : ''}" data-action="charts-view" data-view="net" aria-pressed="${isNet}">净收入</button>
    </div>
    ${filterBtn}
  </div>
  <div class="charts-body">
    ${chartZoomBarHtml()}
    ${topCard}
    <section class="card" aria-label="${isNet ? '净收入趋势' : '收支趋势'}">
      <div class="card-head">
        <h2>${isNet ? '净收入趋势' : '收支趋势'}</h2>
        <span class="card-note">${period === 'month' ? '按日' : '按月'}</span>
      </div>
      <div class="chart-legend">${barLegend}</div>
      <div class="chart-frame">
        <div class="chart-yaxis" id="bar-yaxis"></div>
        <div class="chart-scroller" id="bar-scroller" aria-label="收支趋势图，可左右滑动"><div class="chart-track" id="bar-chart"></div></div>
      </div>
      <div id="bar-readout" class="chart-readout">${barReadout(data, state.chartPick.bars)}</div>
    </section>
    <section class="card" aria-label="${isNet ? '累计净收入' : '收入与支出'}">
      <div class="card-head">
        <h2>${isNet ? '累计净收入' : '收入与支出'}</h2>
        <span class="card-note">${isNet ? '期内累计' : (period === 'month' ? '每日金额' : '每月金额')}</span>
      </div>
      ${isNet ? '' : '<div class="chart-legend line-legend"><span><i class="dot-income"></i>收入</span><span><i class="dot-expense"></i>支出</span></div>'}
      <div class="chart-frame">
        <div class="chart-yaxis" id="line-yaxis"></div>
        <div class="chart-scroller" id="line-scroller" aria-label="${isNet ? '累计净收入图' : '收入与支出折线图'}，可左右滑动"><div class="chart-track" id="line-chart"></div></div>
      </div>
      <div id="line-readout" class="chart-readout">${lineReadout(data, state.chartPick.line)}</div>
    </section>
  </div>`;
}

function captureChartScroll() {
  const ratioOf = (id) => {
    const sc = document.getElementById(id);
    if (!sc || !sc.scrollWidth) return null;
    return (sc.scrollLeft + sc.clientWidth / 2) / sc.scrollWidth;
  };
  return { bars: ratioOf('bar-scroller'), line: ratioOf('line-scroller') };
}

function restoreChartScroll(id, ratio) {
  const sc = document.getElementById(id);
  if (!sc) return;
  if (Number.isFinite(ratio)) sc.scrollLeft = Math.max(0, ratio * sc.scrollWidth - sc.clientWidth / 2);
  else sc.scrollLeft = sc.scrollWidth;
}

function syncChartZoomUI() {
  const label = document.getElementById('chart-zoom-label');
  if (label) label.textContent = Math.round(state.chartZoom * 100) + '%';
  const out = document.querySelector('[data-action="chart-zoom-out"]');
  const inn = document.querySelector('[data-action="chart-zoom-in"]');
  const atMin = state.chartZoom <= CHART_MIN_ZOOM + 0.0001;
  const atMax = state.chartZoom >= CHART_MAX_ZOOM - 0.0001;
  if (out) out.disabled = atMin;
  if (inn) inn.disabled = atMax;
  const reset = document.querySelector('[data-action="chart-zoom-reset"]');
  if (reset) reset.style.visibility = Math.abs(state.chartZoom - 1) < 0.005 ? 'hidden' : 'visible';
}

function drawCharts({ ratios, fresh = false } = {}) {
  cancelChartMomentum();
  if (state.view !== 'charts') return;
  if (!fresh && ratios === undefined) ratios = captureChartScroll();
  const data = getChartData();
  syncChartZoomUI();
  const barY = document.getElementById('bar-yaxis');
  const barScroller = document.getElementById('bar-scroller');
  const barTrack = document.getElementById('bar-chart');
  const lineY = document.getElementById('line-yaxis');
  const lineScroller = document.getElementById('line-scroller');
  const lineTrack = document.getElementById('line-chart');
  if (!barY || !barScroller || !barTrack || !lineY || !lineScroller || !lineTrack) return;
  const barReadoutEl = document.getElementById('bar-readout');
  const lineReadoutEl = document.getElementById('line-readout');
  if (data.periodTxCount <= 0) {
    barY.innerHTML = '';
    lineY.innerHTML = '';
    barTrack.style.width = '100%';
    lineTrack.style.width = '100%';
    barTrack.innerHTML = '<div class="chart-empty">暂无数据</div>';
    lineTrack.innerHTML = '<div class="chart-empty">暂无数据</div>';
    if (barReadoutEl) barReadoutEl.hidden = true;
    if (lineReadoutEl) lineReadoutEl.hidden = true;
    return;
  }
  const slot = CHART_BASE_SLOT * state.chartZoom;
  const bars = buildBarsChart({
    buckets: data.buckets, slot, mode: state.chartsView === 'net' ? 'net' : 'flow',
    selectedIndex: state.chartPick.bars, height: CHART_HEIGHT, axisWidth: CHART_AXIS_WIDTH,
  });
  const line = state.chartsView === 'net'
    ? buildLineChart({
        values: data.buckets.map((b) => b.cumulative), buckets: data.buckets, slot,
        selectedIndex: state.chartPick.line, height: CHART_HEIGHT, axisWidth: CHART_AXIS_WIDTH,
      })
    : buildFlowLineChart({
        buckets: data.buckets, slot, selectedIndex: state.chartPick.line, height: CHART_HEIGHT, axisWidth: CHART_AXIS_WIDTH,
      });
  barY.innerHTML = bars.axisSvg;
  barTrack.style.width = bars.plotWidth + 'px';
  barTrack.innerHTML = bars.plotSvg;
  lineY.innerHTML = line.axisSvg;
  lineTrack.style.width = line.plotWidth + 'px';
  lineTrack.innerHTML = line.plotSvg;
  if (barReadoutEl) { barReadoutEl.hidden = false; barReadoutEl.innerHTML = barReadout(data, state.chartPick.bars); }
  if (lineReadoutEl) { lineReadoutEl.hidden = false; lineReadoutEl.innerHTML = lineReadout(data, state.chartPick.line); }
  restoreChartScroll('bar-scroller', ratios ? ratios.bars : null);
  restoreChartScroll('line-scroller', ratios ? ratios.line : null);
}

function clampChartZoom(z) {
  return Math.min(CHART_MAX_ZOOM, Math.max(CHART_MIN_ZOOM, z));
}

function setChartZoom(z) {
  const next = clampChartZoom(z);
  if (Math.abs(next - state.chartZoom) < 0.0005) return;
  const ratios = state.view === 'charts' ? captureChartScroll() : null;
  state.chartZoom = next;
  if (state.view === 'charts') drawCharts({ ratios });
}

function zoomChartBy(factor) {
  setChartZoom(state.chartZoom * factor);
}

function pickChartBucket(kind, index) {
  if (kind !== 'bars' && kind !== 'line') return;
  const data = getChartData();
  if (!Number.isInteger(index) || index < 0 || index >= data.buckets.length) return;
  state.chartPick[kind] = index;
  drawCharts();
}

function handleChartTap(scroller, clientX) {
  const kind = scroller.id === 'bar-scroller' ? 'bars' : 'line';
  const track = scroller.querySelector('.chart-track');
  const data = getChartData();
  if (!track || data.periodTxCount <= 0) return;
  const rect = track.getBoundingClientRect();
  const contentX = clientX - rect.left;
  const slot = CHART_BASE_SLOT * state.chartZoom;
  const index = Math.floor(contentX / slot);
  if (index >= 0 && index < data.buckets.length) pickChartBucket(kind, index);
}

function chartScrollerFromTarget(target) {
  return target && target.closest ? target.closest('.chart-scroller') : null;
}

function cancelChartMomentum() {
  const m = chartMomentum;
  if (!m) return;
  chartMomentum = null;
  if (m.raf) cancelAnimationFrame(m.raf);
}

/** 手指抬起后按松手速度继续滚动，每帧按指数摩擦减速；到边界或速度足够小自动停止。 */
function startChartMomentum(scroller, velocity) {
  cancelChartMomentum();
  if (!scroller || !Number.isFinite(velocity)) return;
  let v = Math.max(-CHART_INERTIA_MAX_VELOCITY, Math.min(CHART_INERTIA_MAX_VELOCITY, velocity));
  if (Math.abs(v) < CHART_INERTIA_MIN_VELOCITY) return;
  const token = { scroller, raf: 0 };
  chartMomentum = token;
  let last = performance.now();
  const step = (now) => {
    if (chartMomentum !== token) return;
    const dt = Math.min(40, Math.max(1, now - last));
    last = now;
    const before = scroller.scrollLeft;
    scroller.scrollLeft = before + v * dt;
    const after = scroller.scrollLeft;
    if (Math.abs(after - before) < 0.05) { cancelChartMomentum(); return; }
    v *= Math.exp(-CHART_INERTIA_FRICTION * dt);
    if (Math.abs(v) < CHART_INERTIA_STOP_VELOCITY) { cancelChartMomentum(); return; }
    token.raf = requestAnimationFrame(step);
  };
  token.raf = requestAnimationFrame(step);
}

/** 根据最近约 100ms 的触点样本求松手瞬时速度（px/ms）；停顿后再松手不产生惯性。 */
function chartDragReleaseVelocity(drag) {
  const samples = drag && drag.samples;
  if (!samples || samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  if (performance.now() - last.t > 90) return 0;
  let first = samples[0];
  for (let i = 0; i < samples.length - 1; i++) {
    if (last.t - samples[i].t <= 100) { first = samples[i]; break; }
  }
  const dt = last.t - first.t;
  if (dt < 4) return 0;
  const vx = (last.x - first.x) / dt;
  return Number.isFinite(vx) ? vx : 0;
}

function handleChartPointerDown(e) {
  if (e.pointerType === 'mouse') return;
  const sc = chartScrollerFromTarget(e.target);
  if (!sc) return;
  // 触到图表立即接住仍在惯性滚动的列表，避免和新的手势打架。
  cancelChartMomentum();
  chartTouches.set(e.pointerId, { x: e.clientX, y: e.clientY, scroller: sc });
  try { sc.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  if (chartTouches.size === 1) {
    chartDrag = { scroller: sc, pointerId: e.pointerId, startX: e.clientX, startScroll: sc.scrollLeft, moved: false, samples: [{ x: e.clientX, t: performance.now() }] };
    chartPinch = null;
  } else if (chartTouches.size === 2) {
    const pts = [...chartTouches.values()];
    chartPinch = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, zoom: state.chartZoom };
    if (chartDrag) chartDrag.moved = true;
  }
}

function handleChartPointerMove(e) {
  if (e.pointerType === 'mouse') return;
  const p = chartTouches.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX;
  p.y = e.clientY;
  if (chartTouches.size >= 2 && chartPinch) {
    if (e.cancelable) e.preventDefault();
    const pts = [...chartTouches.values()];
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
    const next = clampChartZoom(chartPinch.zoom * (dist / chartPinch.dist));
    if (Math.abs(next - state.chartZoom) > 0.002) setChartZoom(next);
  } else if (chartDrag && chartDrag.pointerId === e.pointerId) {
    const now = performance.now();
    const dx = e.clientX - chartDrag.startX;
    if (Math.abs(dx) > 4) chartDrag.moved = true;
    if (chartDrag.moved) chartDrag.scroller.scrollLeft = chartDrag.startScroll - dx;
    chartDrag.samples.push({ x: e.clientX, t: now });
    while (chartDrag.samples.length > 2 && now - chartDrag.samples[0].t > 100) chartDrag.samples.shift();
  }
}

function handleChartPointerEnd(e) {
  if (e.pointerType === 'mouse') return;
  const p = chartTouches.get(e.pointerId);
  if (!p) return;
  const wasSingle = chartTouches.size === 1;
  chartTouches.delete(e.pointerId);
  try { if (p.scroller.hasPointerCapture && p.scroller.hasPointerCapture(e.pointerId)) p.scroller.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  if (chartTouches.size < 2) chartPinch = null;
  if (chartTouches.size === 0) {
    const drag = chartDrag;
    if (drag && drag.pointerId === e.pointerId && e.type === 'pointerup' && wasSingle) {
      if (!drag.moved) {
        handleChartTap(drag.scroller, e.clientX);
      } else {
        const fingerVx = chartDragReleaseVelocity(drag);
        if (fingerVx) startChartMomentum(drag.scroller, -fingerVx);
      }
    }
    chartDrag = null;
  }
}

function handleChartWheel(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  const sc = chartScrollerFromTarget(e.target);
  if (!sc) return;
  e.preventDefault();
  cancelChartMomentum();
  if (!e.deltaY) return;
  zoomChartBy(Math.exp(-e.deltaY * 0.0018));
}
/* ---------- 统计页 ---------- */

function statsWeekLabel(start, end) {
  const y = start.getFullYear();
  const y2 = end.getFullYear();
  const m = start.getMonth() + 1;
  const m2 = end.getMonth() + 1;
  const d = start.getDate();
  const d2 = end.getDate();
  if (y !== y2) return y + '年' + m + '月' + d + '日 – ' + y2 + '年' + m2 + '月' + d2 + '日';
  if (m !== m2) return y + '年' + m + '月' + d + '日 – ' + m2 + '月' + d2 + '日';
  return y + '年' + m + '月' + d + '日 – ' + d2 + '日';
}

function getStatsRange() {
  const now = new Date();
  const mode = state.statsMode;
  if (mode === 'custom') {
    const s = parseDateOnly(state.statsCustom.start);
    const e = parseDateOnly(state.statsCustom.end);
    if (!s || !e) return { mode, invalid: true, error: '请选择开始和结束日期' };
    if (s.getTime() > e.getTime()) return { mode, invalid: true, error: '开始日期不能晚于结束日期' };
    const start = startOfDay(s);
    const end = endOfDay(e);
    const days = daysBetweenInclusive(start, end);
    const prevEnd = endOfDay(addDays(start, -1));
    const prevStart = startOfDay(addDays(start, -days));
    return { mode, start, end, prevStart, prevEnd, label: '', isCurrent: false, nextDisabled: true, isCustom: true };
  }
  const anchor = state.statsAnchor;
  let start, end, prevStart, prevEnd, nextStart, label;
  if (mode === 'day') {
    start = startOfDay(anchor);
    end = endOfDay(anchor);
    prevStart = startOfDay(addDays(start, -1));
    prevEnd = endOfDay(prevStart);
    nextStart = addDays(start, 1);
    label = formatDayCN(start, { weekday: true });
  } else if (mode === 'week') {
    start = startOfWeek(anchor);
    end = endOfDay(addDays(start, 6));
    prevStart = startOfDay(addDays(start, -7));
    prevEnd = endOfDay(addDays(prevStart, 6));
    nextStart = addDays(start, 7);
    label = statsWeekLabel(start, end);
  } else if (mode === 'year') {
    start = startOfYear(anchor);
    end = endOfYear(anchor);
    prevStart = startOfYear(new Date(start.getFullYear() - 1, 0, 1));
    prevEnd = endOfYear(prevStart);
    nextStart = new Date(start.getFullYear() + 1, 0, 1);
    label = start.getFullYear() + '年';
  } else {
    start = startOfMonth(anchor);
    end = endOfMonth(anchor);
    prevStart = startOfMonth(addMonths(start, -1));
    prevEnd = endOfMonth(prevStart);
    nextStart = addMonths(start, 1);
    label = formatMonthCN(start);
  }
  const nowTime = now.getTime();
  return {
    mode, start, end, prevStart, prevEnd, label,
    isCurrent: nowTime >= start.getTime() && nowTime <= end.getTime(),
    nextDisabled: nextStart.getTime() > nowTime,
  };
}

/** 统计日历标记：绿点=当天有收入记录，黄点=当天有支出记录；跟随统计筛选条件。 */
function getStatsCalendarMarkers(year, month) {
  const map = {};
  const filtered = filterByAnalysis(state.transactions, state.statsFilters);
  for (const tx of filtered) {
    const d = new Date(tx.time);
    if (d.getFullYear() !== year || d.getMonth() !== month) continue;
    const iso = formatDateISO(d);
    if (!map[iso]) map[iso] = { income: false, expense: false };
    map[iso][tx.type] = true;
  }
  return map;
}

function rankByCategory(txs, type) {
  const totals = new Map();
  for (const tx of txs) {
    if (tx.type !== type) continue;
    const item = totals.get(tx.categoryId) || { value: 0, count: 0 };
    item.value += tx.amount;
    item.count += 1;
    totals.set(tx.categoryId, item);
  }
  return [...totals.entries()].map(([id, item]) => {
    const c = catById(id);
    return { id, name: c.name, color: safeColor(c.color), value: item.value, count: item.count };
  }).sort((a, b) => (b.value - a.value) || a.name.localeCompare(b.name, 'zh-CN'));
}

function rankNetContributions(txs) {
  const totals = new Map();
  for (const tx of txs) {
    const item = totals.get(tx.categoryId) || { value: 0, count: 0 };
    item.value += tx.type === 'income' ? tx.amount : -tx.amount;
    item.count += 1;
    totals.set(tx.categoryId, item);
  }
  return [...totals.entries()].map(([id, item]) => {
    const c = catById(id);
    return { id, name: c.name, color: safeColor(c.color), value: item.value, count: item.count };
  }).sort((a, b) => (Math.abs(b.value) - Math.abs(a.value)) || a.name.localeCompare(b.name, 'zh-CN'));
}

function statsPeriodControl(range) {
  if (state.statsMode === 'custom') {
    const startCls = state.statsCustom.start ? '' : ' is-empty';
    const endCls = state.statsCustom.end ? '' : ' is-empty';
    return `<div class="date-range">
      <button type="button" class="date-picker-btn${startCls}" data-action="stats-custom-pick" data-field="start" aria-label="选择开始日期">${icon('calendar', 16)}<span class="dp-label">${esc(state.statsCustom.start || '开始日期')}</span></button>
      <span class="range-sep">至</span>
      <button type="button" class="date-picker-btn${endCls}" data-action="stats-custom-pick" data-field="end" aria-label="选择结束日期">${icon('calendar', 16)}<span class="dp-label">${esc(state.statsCustom.end || '结束日期')}</span></button>
    </div>`;
  }
  const labelHtml = state.statsMode === 'day'
    ? `<button type="button" class="period-label period-label-btn" data-action="stats-open-calendar" aria-label="选择日期，打开日历">${esc(range.label)}${icon('calendar', 16)}</button>`
    : `<span class="period-label" aria-live="polite">${esc(range.label)}</span>`;
  return `<div class="period-nav">
    <button type="button" class="icon-btn" data-action="stats-prev" aria-label="上一周期">${icon('chevron-left', 20)}</button>
    ${labelHtml}
    <button type="button" class="icon-btn" data-action="stats-next" aria-label="下一周期"${range.nextDisabled ? ' disabled' : ''}>${icon('chevron-right', 20)}</button>
    ${range.isCurrent ? '' : `<button type="button" class="text-btn" data-action="stats-current">本期</button>`}
  </div>`;
}

function viewStats() {
  const modeNames = [['day', '日'], ['week', '周'], ['month', '月'], ['year', '年'], ['custom', '自定义']];
  const tabs = modeNames.map(([mode, label]) =>
    `<button type="button" class="${state.statsMode === mode ? 'active' : ''}" data-action="stats-mode" data-mode="${mode}" aria-pressed="${state.statsMode === mode}">${label}</button>`
  ).join('');
  const range = getStatsRange();
  const view = state.statsView === 'net' ? 'net' : 'flow';
  const filterCount = countAnalysisFilters(state.statsFilters);
  const controls = `<div class="stats-controls">
    <div class="segmented stats-tabs" role="group" aria-label="统计周期">${tabs}</div>
    ${statsPeriodControl(range)}
    <div class="stats-tools">
      <div class="segmented small stats-view-toggle" role="group" aria-label="统计口径">
        <button type="button" class="${view === 'flow' ? 'active' : ''}" data-action="stats-view" data-view="flow" aria-pressed="${view === 'flow'}">支出/收入</button>
        <button type="button" class="${view === 'net' ? 'active' : ''}" data-action="stats-view" data-view="net" aria-pressed="${view === 'net'}">净收入</button>
      </div>
      <button type="button" class="filter-btn${filterCount ? ' has-filter' : ''}" data-action="open-analysis-filter" data-target="stats" aria-label="筛选统计${filterCount ? '，已选 ' + filterCount + ' 项' : ''}">${icon('filter', 19)}${filterCount ? `<span class="filter-count">${filterCount}</span>` : ''}</button>
    </div>
  </div>`;
  const head = `<header class="page-head"><h1 class="page-title">统计</h1></header>`;

  if (range.invalid) return head + controls + `<div class="range-error">${esc(range.error)}</div>`;

  const filteredAll = filterByAnalysis(state.transactions, state.statsFilters);
  const cur = txInRange(filteredAll, range.start, range.end);
  const prev = txInRange(filteredAll, range.prevStart, range.prevEnd);
  const income = sumType(cur, 'income');
  const expense = sumType(cur, 'expense');
  const net = income - expense;
  const runningBalance = cumulativeBalance(filteredAll, range.end.getTime());
  const prevIncome = sumType(prev, 'income');
  const prevExpense = sumType(prev, 'expense');
  const prevNet = prevIncome - prevExpense;
  const totalDays = daysBetweenInclusive(range.start, range.end);
  const today = new Date();
  let countedDays;
  if (endOfDay(today).getTime() < range.start.getTime()) countedDays = totalDays;
  else countedDays = Math.max(1, Math.min(totalDays, daysBetweenInclusive(range.start, today)));
  const avgExpense = Math.round(expense / countedDays);
  const heroSign = net < 0 ? '-' : '';

  let rankHtml;
  let rankHeadRight;
  if (view === 'net') {
    const ranking = rankNetContributions(cur);
    rankHeadRight = `<span class="card-note">收入为正 · 支出为负</span>`;
    if (ranking.length) {
      const maxAbs = Math.max(...ranking.map((item) => Math.abs(item.value)), 1);
      rankHtml = `<ol class="rank-list">${ranking.map((item, i) => {
        const width = (Math.abs(item.value) / maxAbs) * 100;
        const color = item.value > 0 ? 'var(--income)' : item.value < 0 ? 'var(--expense)' : 'var(--muted)';
        const amountClass = item.value > 0 ? 'income-text' : item.value < 0 ? 'expense-text' : '';
        return `<li class="rank-item">
          <span class="rank-no">${String(i + 1).padStart(2, '0')}</span>
          <div class="rank-main">
            <div class="rank-top"><span class="rank-name">${esc(item.name)}</span><span class="rank-meta">${item.count} 笔</span></div>
            <div class="rank-track"><span class="rank-fill" style="width:${width.toFixed(2)}%;background:${color}"></span></div>
          </div>
          <span class="rank-amount ${amountClass}">${fmtSignedValue(item.value)}</span>
        </li>`;
      }).join('')}</ol>`;
    } else {
      rankHtml = `<p class="rank-empty">该时段没有可统计的记录</p>`;
    }
  } else {
    const type = state.statsType;
    const ranking = rankByCategory(cur, type);
    const rankTotal = ranking.reduce((sum, item) => sum + item.value, 0);
    const typeLabel = type === 'income' ? '收入' : '支出';
    rankHeadRight = `<div class="segmented small" role="group" aria-label="排行类型">
      <button type="button" class="${type === 'expense' ? 'active' : ''}" data-action="stats-type" data-type="expense" aria-pressed="${type === 'expense'}">支出</button>
      <button type="button" class="${type === 'income' ? 'active' : ''}" data-action="stats-type" data-type="income" aria-pressed="${type === 'income'}">收入</button>
    </div>`;
    rankHtml = ranking.length
      ? `<ol class="rank-list">${ranking.map((item, i) => {
          const pct = rankTotal > 0 ? (item.value / rankTotal) * 100 : 0;
          const amountClass = type === 'expense' ? 'expense-text' : 'income-text';
          return `<li class="rank-item">
            <span class="rank-no">${String(i + 1).padStart(2, '0')}</span>
            <div class="rank-main">
              <div class="rank-top"><span class="rank-name">${esc(item.name)}</span><span class="rank-meta">${item.count} 笔 · ${pct.toFixed(1)}%</span></div>
              <div class="rank-track"><span class="rank-fill" style="width:${pct.toFixed(2)}%;background:${item.color}"></span></div>
            </div>
            <span class="rank-amount ${amountClass}">${fmt(item.value)}</span>
          </li>`;
        }).join('')}</ol>`
      : `<p class="rank-empty">该时段没有${typeLabel}记录</p>`;
  }

  return head + controls + `
  <section class="stats-summary" aria-label="收支统计">
    <div class="summary-label">净收入</div>
    <div class="hero-amount ${moneyClass(net)}"><span class="hero-symbol">${heroSign}${esc(currency())}</span>${formatNumber(Math.abs(net))}</div>
    <div class="stats-sub"><span>${esc(deltaNetText(net, prevNet))}</span><span class="sep">·</span><span>共 ${cur.length} 笔</span></div>
    <dl class="stat-rows">
      <div class="stat-row"><dt>收入</dt><dd><span class="stat-delta">${esc(deltaText(income, prevIncome))}</span><b class="income-text">${fmt(income)}</b></dd></div>
      <div class="stat-row"><dt>支出</dt><dd><span class="stat-delta">${esc(deltaText(expense, prevExpense))}</span><b class="expense-text">${fmt(expense)}</b></dd></div>
      <div class="stat-row"><dt>结余</dt><dd><span class="stat-delta"></span><b class="${moneyClass(runningBalance)}">${fmt(runningBalance)}</b></dd></div>
      <div class="stat-row"><dt>日均支出</dt><dd><span class="stat-delta">按 ${countedDays} 天计</span><b class="expense-text">${fmt(avgExpense)}</b></dd></div>
    </dl>
  </section>
  <section class="rank-section" aria-label="分类排行">
    <div class="rank-head">
      <h2>${view === 'net' ? '净收入贡献排行' : '分类排行'}</h2>
      ${rankHeadRight}
    </div>
    ${rankHtml}
  </section>`;
}

/* ---------- 设置页 ---------- */

function viewSettings() {
  const s = state.settings;
  const lastBackup = s.lastBackupAt ? formatDateTimeCN(s.lastBackupAt) : '尚未备份';
  const expCount = state.categories.filter((c) => c.type === 'expense' && !c.archived).length;
  const incCount = state.categories.filter((c) => c.type === 'income' && !c.archived).length;
  const st = state.storage;
  const storageText = st.supported ? (st.persisted ? '已开启' : '未开启') : '不支持';
  const usageText = st.supported ? formatBytes(st.usage) : '—';
  const themeOptions = [['system', '自动'], ['light', '浅色'], ['dark', '深色']];
  const themeButtons = themeOptions.map(([value, label]) =>
    `<button type="button" class="${s.theme === value ? 'active' : ''}" data-action="theme-set" data-theme-value="${value}" aria-pressed="${s.theme === value}">${label}</button>`
  ).join('');
  const share = state.shareSupported;
  const shareJson = share ? `<button type="button" class="btn btn-quiet btn-sm" data-action="share-json">${icon('share', 15)}分享</button>` : '';
  const shareCsv = share ? `<button type="button" class="btn btn-quiet btn-sm" data-action="share-csv">${icon('share', 15)}分享</button>` : '';
  const applyBtn = st.supported && !st.persisted ? `<button type="button" class="text-btn apply-btn" data-action="request-persist">申请</button>` : '';
  const hasBg = !!(state.background && state.background.url);
  const bgStatus = hasBg ? esc(state.background.name || '自定义图片') : '选择一张本地图片作为底图';

  return `<header class="page-head"><h1 class="page-title">设置</h1></header>
  <div class="settings-page">
    <h2 class="group-title">数据与备份</h2>
    <section class="group-card">
      <div class="backup-head"><span class="label">上次完整备份</span><b class="backup-time">${esc(lastBackup)}</b></div>
      <div class="data-item">
        <div class="data-info"><div class="data-name">完整备份 <span class="format-tag">JSON</span></div><small>记录、分类、账户和设置</small></div>
        <div class="data-actions">${shareJson}<button type="button" class="btn btn-quiet btn-sm" data-action="download-json">${icon('download', 15)}下载</button></div>
      </div>
      <div class="data-item">
        <div class="data-info"><div class="data-name">表格文件 <span class="format-tag">CSV</span></div><small>可用 Excel、WPS 打开</small></div>
        <div class="data-actions">${shareCsv}<button type="button" class="btn btn-quiet btn-sm" data-action="download-csv">${icon('download', 15)}下载</button></div>
      </div>
      <div class="group-footer"><button type="button" class="btn btn-outline btn-block" data-action="import-trigger">${icon('upload', 17)}导入备份或 CSV</button></div>
    </section>

    <h2 class="group-title">账本</h2>
    <section class="group-card">
      <button type="button" class="setting-row" data-action="open-categories">
        <span class="row-icon">${icon('tag', 19)}</span><span class="row-text">分类管理</span><span class="row-value">支出 ${expCount} · 收入 ${incCount}</span>${icon('chevron-right', 18)}
      </button>
      <button type="button" class="setting-row" data-action="open-accounts">
        <span class="row-icon">${icon('wallet', 19)}</span><span class="row-text">账户管理</span><span class="row-value">${state.accounts.length} 个账户</span>${icon('chevron-right', 18)}
      </button>
    </section>

    <h2 class="group-title">偏好</h2>
    <section class="group-card">
      <div class="setting-row">
        <span class="row-icon">${icon('theme', 19)}</span><span class="row-text">外观</span>
        <div class="segmented small theme-select" role="group" aria-label="外观">${themeButtons}</div>
      </div>
      <div class="setting-row">
        <span class="row-icon">${icon('image', 19)}</span>
        <span class="row-text">背景图片<small>${bgStatus}</small></span>
        <button type="button" class="btn btn-quiet btn-sm" data-action="open-background">${hasBg ? '管理' : '选择'}</button>
      </div>
      <div class="setting-row">
        <span class="row-icon">${icon('bell', 19)}</span>
        <span class="row-text">备份提醒<small>超过 ${s.backupReminderDays || 7} 天未备份时提示</small></span>
        <button type="button" class="switch" role="switch" aria-checked="${s.backupReminder}" aria-label="备份提醒" data-action="toggle-reminder"><span class="switch-knob"></span></button>
      </div>
      <div class="setting-row">
        <span class="row-icon">${icon('coin', 19)}</span>
        <label class="row-text" for="currency-input">货币符号</label>
        <input id="currency-input" class="currency-input" type="text" maxlength="3" value="${esc(s.currency)}" autocomplete="off" aria-label="货币符号" data-currency>
      </div>
    </section>

    <h2 class="group-title">存储</h2>
    <section class="group-card">
      <div class="setting-row">
        <span class="row-icon">${icon('shield', 19)}</span>
        <span class="row-text">持久存储<small>向浏览器申请，降低被自动清理的概率</small></span>
        <span class="status-value${st.persisted ? ' ok' : ''}">${storageText}</span>
        ${applyBtn}
      </div>
      <div class="setting-row">
        <span class="row-icon">${icon('database', 19)}</span>
        <span class="row-text">已用空间<small>含账本、背景图与离线程序缓存</small></span>
        <span class="status-value" id="storage-usage">${usageText}</span>
      </div>
      <div class="setting-row">
        <span class="row-icon">${icon('phone', 19)}</span>
        <span class="row-text">运行方式</span>
        <span class="status-value">${state.standalone ? '桌面应用' : '浏览器内'}</span>
      </div>
      <button type="button" class="setting-row" data-action="clear-transactions">
        <span class="row-icon">${icon('receipt', 19)}</span>
        <span class="row-text grow">清除全部账目记录<small>只删除收支记录，保留分类、账户、设置和背景</small></span>
      </button>
      <button type="button" class="setting-row storage-danger-row" data-action="reset-all">
        <span class="row-icon">${icon('trash', 19)}</span>
        <span class="row-text grow">恢复初始状态<small>清除全部本机数据并恢复默认，不可撤销</small></span>
      </button>
      <p class="group-note">账本只保存在当前浏览器，清除网站数据或卸载浏览器会全部丢失，请定期备份。持久存储是浏览器的授权状态，恢复初始状态会清除数据，但不会撤销该授权。</p>
    </section>

    <p class="app-foot">记账 ${APP_VERSION} · 离线可用</p>
  </div>`;
}
/* ---------- 弹层基础 ---------- */

function sheetHead(title) {
  return `<div class="sheet-head"><h2 class="sheet-title" id="sheet-title">${esc(title)}</h2><button type="button" class="icon-btn" data-action="close-layer" aria-label="关闭">${icon('x', 20)}</button></div>`;
}

function renderLayer() {
  const layer = state.layer;
  if (!layer) {
    layerEl.innerHTML = '';
  } else {
    let html = '';
    if (layer.kind === 'tx') html = layerTx(layer);
    else if (layer.kind === 'filter') html = layerFilter(layer);
    else if (layer.kind === 'categories') html = layerCategories(layer);
    else if (layer.kind === 'cat-form') html = layerCategoryForm(layer);
    else if (layer.kind === 'accounts') html = layerAccounts(layer);
    else if (layer.kind === 'acc-form') html = layerAccountForm(layer);
    else if (layer.kind === 'import-json') html = layerImportJson(layer);
    else if (layer.kind === 'import-csv') html = layerImportCsv(layer);
    else if (layer.kind === 'background') html = layerBackground(layer);
    layerEl.innerHTML = html;
  }
  syncModalState();
}

function openLayer(layer) { state.layer = layer; renderLayer(); }

function closeLayer() {
  state.layer = null;
  state.picker = null;
  layerEl.innerHTML = '';
  pickerEl.innerHTML = '';
  syncModalState();
}

function renderDialog() {
  const d = state.dialog;
  if (!d) {
    dialogEl.innerHTML = '';
  } else {
    const cancel = d.hideCancel ? '' : `<button type="button" class="btn btn-outline" data-action="dialog-cancel">${esc(d.cancelLabel || '取消')}</button>`;
    dialogEl.innerHTML = `<div class="dialog-overlay">
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-message">
        <h2 class="dialog-title" id="dialog-title">${esc(d.title)}</h2>
        <p class="dialog-message" id="dialog-message">${esc(d.message)}</p>
        <div class="dialog-actions">${cancel}<button type="button" class="btn ${d.danger ? 'btn-danger' : 'btn-primary'}" data-action="dialog-confirm">${esc(d.confirmLabel || '确定')}</button></div>
      </div>
    </div>`;
    const focusBtn = dialogEl.querySelector('[data-action="dialog-confirm"]');
    if (focusBtn) focusBtn.focus({ preventScroll: true });
  }
  syncModalState();
}

function openDialog(options) {
  state.dialog = { title: '', message: '', confirmLabel: '确定', cancelLabel: '取消', danger: false, hideCancel: false, onConfirm: null, ...options };
  renderDialog();
}

function closeDialog() { state.dialog = null; renderDialog(); }

async function confirmDialog() {
  const d = state.dialog;
  if (!d) return;
  state.dialog = null;
  renderDialog();
  try { if (typeof d.onConfirm === 'function') await d.onConfirm(); }
  catch (err) { console.error(err); showToast('操作失败，请重试'); }
}

function alertDialog(title, message) { openDialog({ title, message, confirmLabel: '知道了', hideCancel: true }); }

/* ---------- 日历 / 账户选择器 ---------- */

function renderPicker() {
  const p = state.picker;
  if (!p) {
    pickerEl.innerHTML = '';
  } else if (p.kind === 'calendar') {
    pickerEl.innerHTML = calendarPickerHtml(p);
  } else if (p.kind === 'account') {
    pickerEl.innerHTML = accountPickerHtml(p);
  } else if (p.kind === 'time') {
    pickerEl.innerHTML = timePickerHtml(p);
    centerTimeSelections();
  } else {
    pickerEl.innerHTML = '';
  }
  syncModalState();
}

function openCalendarPicker({ value, onPick, allowClear = false, clearLabel = '清除', markersMode = null }) {
  const d = value ? parseDateOnly(value) : null;
  const base = d || new Date();
  state.picker = { kind: 'calendar', value: value || '', viewYear: base.getFullYear(), viewMonth: base.getMonth(), onPick, allowClear, clearLabel, markersMode };
  renderPicker();
}

function openAccountPicker({ value, onPick }) {
  state.picker = { kind: 'account', value: value || '', onPick };
  renderPicker();
}

function centerTimeSelections() {
  requestAnimationFrame(() => {
    pickerEl.querySelectorAll('.time-list').forEach((list) => {
      const sel = list.querySelector('.time-option.selected');
      if (!sel || !list.clientHeight) return;
      const lr = list.getBoundingClientRect();
      const sr = sel.getBoundingClientRect();
      list.scrollTop += (sr.top - lr.top) - (list.clientHeight - sr.height) / 2;
    });
  });
}

function openTimePicker({ value, onPick }) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
  const now = new Date();
  let hour = m ? Number(m[1]) : now.getHours();
  let minute = m ? Number(m[2]) : now.getMinutes();
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) hour = 0;
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) minute = 0;
  state.picker = { kind: 'time', hour: Math.floor(hour), minute: Math.floor(minute), onPick };
  renderPicker();
}

function timePickerHtml(p) {
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  const hourOptions = Array.from({ length: 24 }, (_, h) => {
    const v = String(h).padStart(2, '0');
    const on = h === p.hour;
    return `<button type="button" class="time-option${on ? ' selected' : ''}" data-action="time-pick-hour" data-value="${v}" role="option" aria-selected="${on}">${v}</button>`;
  }).join('');
  const minuteOptions = Array.from({ length: 60 }, (_, n) => {
    const v = String(n).padStart(2, '0');
    const on = n === p.minute;
    return `<button type="button" class="time-option${on ? ' selected' : ''}" data-action="time-pick-minute" data-value="${v}" role="option" aria-selected="${on}">${v}</button>`;
  }).join('');
  return `<div class="picker-overlay time-overlay">
    <div class="picker-sheet time-sheet" role="dialog" aria-modal="true" aria-labelledby="picker-title">
      <div class="picker-head"><h2 id="picker-title">选择时间</h2><button type="button" class="icon-btn" data-action="close-picker" aria-label="关闭时间选择">${icon('x', 20)}</button></div>
      <div class="time-preview" aria-live="polite">${icon('clock', 21)}<span id="time-preview-value">${hh}:${mm}</span></div>
      <div class="time-columns">
        <div class="time-column"><div class="time-col-head">时</div><div class="time-list" role="listbox" aria-label="小时">${hourOptions}</div></div>
        <span class="time-colon" aria-hidden="true">:</span>
        <div class="time-column"><div class="time-col-head">分</div><div class="time-list" role="listbox" aria-label="分钟">${minuteOptions}</div></div>
      </div>
      <div class="time-actions">
        <button type="button" class="btn btn-outline" data-action="close-picker">取消</button>
        <button type="button" class="btn btn-primary" data-action="time-confirm">确定</button>
      </div>
    </div>
  </div>`;
}

function closePicker() { state.picker = null; renderPicker(); }

function calendarPickerHtml(p) {
  const first = new Date(p.viewYear, p.viewMonth, 1);
  const offset = (first.getDay() + 6) % 7;
  const days = daysInMonth(p.viewYear, p.viewMonth);
  const todayISO = formatDateISO(new Date());
  const markers = p.markersMode === 'stats' ? getStatsCalendarMarkers(p.viewYear, p.viewMonth) : {};
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<span class="cal-cell empty" aria-hidden="true"></span>');
  for (let day = 1; day <= days; day++) {
    const iso = p.viewYear + '-' + String(p.viewMonth + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    const cls = ['cal-cell'];
    if (iso === todayISO) cls.push('today');
    if (iso === p.value) cls.push('selected');
    const mark = markers[iso];
    const dots = mark && (mark.income || mark.expense)
      ? `<span class="cal-dots">${mark.income ? '<i class="cal-dot income"></i>' : ''}${mark.expense ? '<i class="cal-dot expense"></i>' : ''}</span>`
      : '<span class="cal-dots"></span>';
    const markText = mark ? ((mark.income ? ' 有收入记录' : '') + (mark.expense ? ' 有支出记录' : '')) : '';
    cells.push(`<button type="button" class="${cls.join(' ')}" data-action="calendar-pick" data-date="${iso}" aria-label="${p.viewYear}年${p.viewMonth + 1}月${day}日${markText}" aria-pressed="${iso === p.value}"><span>${day}</span>${dots}</button>`);
  }
  const weekdays = ['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span>${w}</span>`).join('');
  const foot = p.allowClear ? `<div class="calendar-foot"><button type="button" class="text-btn" data-action="calendar-clear">${esc(p.clearLabel)}</button></div>` : '';
  return `<div class="picker-overlay calendar-overlay">
    <div class="calendar-sheet" role="dialog" aria-modal="true" aria-label="选择日期">
      <div class="calendar-head">
        <button type="button" class="icon-btn" data-action="calendar-prev" aria-label="上个月">${icon('chevron-left', 20)}</button>
        <span class="calendar-title" aria-live="polite">${p.viewYear}年${p.viewMonth + 1}月</span>
        <button type="button" class="icon-btn" data-action="calendar-next" aria-label="下个月">${icon('chevron-right', 20)}</button>
        <button type="button" class="icon-btn" data-action="close-picker" aria-label="关闭日历">${icon('x', 20)}</button>
      </div>
      <div class="calendar-week">${weekdays}</div>
      <div class="calendar-grid">${cells.join('')}</div>
      ${foot}
    </div>
  </div>`;
}

function accountRowHtml(a, isChild, childCount) {
  const p = state.picker;
  const selected = p && p.value === a.id;
  const kind = ACCOUNT_ICONS.includes(a.kind) ? a.kind : 'other';
  const sub = a.parentId ? '子账户' : (childCount ? '主账户 · ' + childCount + ' 个子账户' : '主账户');
  return `<button type="button" class="account-option${isChild ? ' is-child' : ''}${selected ? ' selected' : ''}" data-action="pick-account" data-id="${esc(a.id)}" aria-pressed="${selected}">
    <span class="acc-tile">${icon(kind, 19)}</span>
    <span class="ao-text"><span class="ao-name">${esc(a.name)}</span><span class="ao-sub">${sub}</span></span>
    <span class="ao-check">${selected ? icon('check', 20) : ''}</span>
  </button>`;
}

function accountPickerHtml(p) {
  const rows = [];
  for (const { account, children } of accountTree()) {
    rows.push(accountRowHtml(account, false, children.length));
    for (const child of children) rows.push(accountRowHtml(child, true, 0));
  }
  return `<div class="picker-overlay account-overlay">
    <div class="picker-sheet" role="dialog" aria-modal="true" aria-labelledby="picker-title">
      <div class="picker-head"><h2 id="picker-title">选择账户</h2><button type="button" class="icon-btn" data-action="close-picker" aria-label="关闭账户选择">${icon('x', 20)}</button></div>
      <div class="picker-body">${rows.length ? `<div class="account-list">${rows.join('')}</div>` : `<p class="picker-empty">还没有可用账户，请先到设置中添加。</p>`}</div>
    </div>
  </div>`;
}

function shiftCalendar(delta) {
  const p = state.picker;
  if (!p || p.kind !== 'calendar') return;
  const d = new Date(p.viewYear, p.viewMonth + delta, 1);
  p.viewYear = d.getFullYear();
  p.viewMonth = d.getMonth();
  renderPicker();
}

function chooseCalendarDate(iso) {
  const p = state.picker;
  if (!p || p.kind !== 'calendar') return;
  const cb = p.onPick;
  state.picker = null;
  renderPicker();
  if (typeof cb === 'function') cb(iso);
}

function chooseAccount(id) {
  const p = state.picker;
  if (!p || p.kind !== 'account') return;
  const cb = p.onPick;
  state.picker = null;
  renderPicker();
  if (typeof cb === 'function') cb(id);
}

/* ---------- 记账表单 ---------- */

function pickerCategories(type, selectedId) {
  return state.categories.filter((c) => c.type === type && (!c.archived || c.id === selectedId)).sort(sortByOrder);
}

function txCategoryButtons(type, selectedId) {
  const cats = pickerCategories(type, selectedId);
  if (!cats.length) return `<p class="sheet-note" style="grid-column:1/-1">暂无可用分类，请先在设置中添加。</p>`;
  return cats.map((c) => {
    const active = c.id === selectedId;
    const color = safeColor(c.color);
    return `<button type="button" class="cat-pick${active ? ' active' : ''}" data-action="pick-category" data-id="${esc(c.id)}" aria-pressed="${active}">
      <span class="cat-pick-icon" style="color:${color};background:${color}1f">${icon(c.icon, 21)}</span><span class="cat-pick-name">${esc(c.name)}</span>
    </button>`;
  }).join('');
}

function formatDateLong(iso) {
  const d = parseDateOnly(iso);
  return d ? d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + weekdayCN(d) : iso;
}

function txAccountButtonInner(acc) {
  const kind = ACCOUNT_ICONS.includes(acc.kind) ? acc.kind : 'other';
  return `<span class="pb-tile">${icon(kind, 17)}</span><span class="pb-value">${esc(accountDisplayName(acc))}</span>${icon('chevron-down', 16)}`;
}

function openTxForm(tx = null) {
  const now = new Date();
  let draft;
  if (tx) {
    const dt = new Date(tx.time);
    const date = formatDateISO(dt);
    const time = formatTimeHM(dt);
    draft = {
      type: tx.type, categoryId: tx.categoryId, accountId: tx.accountId,
      amount: centsToInput(tx.amount), date, time, note: tx.note || '',
      initialDate: date, initialTime: time, initialSeconds: dt.getSeconds(), recordedAt: txRecordedAt(tx),
    };
  } else {
    const type = 'expense';
    const cat = categoriesOfType(type)[0];
    const acc = parentAccounts()[0] || accountsSorted()[0];
    const date = formatDateISO(now);
    const time = formatTimeHM(now);
    draft = {
      type, categoryId: cat ? cat.id : '', accountId: acc ? acc.id : '', amount: '', date, time, note: '',
      initialDate: date, initialTime: time, initialSeconds: now.getSeconds(), recordedAt: null,
    };
  }
  state.layer = { kind: 'tx', txId: tx ? tx.id : null, draft };
  renderLayer();
  if (!tx) requestAnimationFrame(() => { const input = document.getElementById('tx-amount'); if (input) input.focus({ preventScroll: true }); });
}

function layerTx(layer) {
  const d = layer.draft;
  const isEdit = !!layer.txId;
  const acc = accById(d.accountId);
  const recordedText = isEdit && Number.isFinite(d.recordedAt) ? formatRecordMinute(d.recordedAt) : '保存时自动生成';
  const deleteBtn = isEdit ? `<button type="button" class="btn btn-outline-danger btn-delete" data-action="tx-delete">删除</button>` : '';
  return `<div class="overlay">
    <div class="sheet sheet-tall" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead(isEdit ? '编辑记录' : '记一笔')}
      <form id="tx-form" class="sheet-form" novalidate>
        <div class="sheet-body tx-form-body">
          <div class="segmented type-toggle" role="group" aria-label="收支类型">
            <button type="button" class="${d.type === 'expense' ? 'active' : ''}" data-action="tx-type" data-type="expense" aria-pressed="${d.type === 'expense'}">支出</button>
            <button type="button" class="${d.type === 'income' ? 'active' : ''}" data-action="tx-type" data-type="income" aria-pressed="${d.type === 'income'}">收入</button>
          </div>
          <div class="amount-field">
            <span class="amount-symbol">${esc(currency())}</span>
            <input id="tx-amount" name="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" maxlength="14" value="${esc(d.amount)}" aria-label="金额">
          </div>
          <p class="form-error" id="tx-error" role="alert" hidden></p>
          <div class="category-section">
            <span class="field-label">分类</span>
            <div class="category-grid" id="tx-cats">${txCategoryButtons(d.type, d.categoryId)}</div>
          </div>
          <div class="form-rows">
            <div class="form-row"><span class="form-label">账户</span>
              <button type="button" class="picker-button" id="tx-account-btn" data-action="tx-open-account" aria-label="选择账户">${txAccountButtonInner(acc)}</button>
            </div>
            <div class="form-row"><span class="form-label">日期</span>
              <button type="button" class="picker-button" id="tx-date-btn" data-action="tx-open-date" aria-label="选择记账日期"><span class="pb-value">${esc(formatDateLong(d.date))}</span>${icon('calendar', 18, 'pb-calendar')}</button>
            </div>
            <div class="form-row"><span class="form-label">时间</span>
              <input id="tx-time" name="time" type="hidden" value="${esc(d.time)}">
              <button type="button" class="picker-button time-picker-button" id="tx-time-btn" data-action="tx-open-time" aria-label="选择记账时间（时:分）"><span class="pb-value">${esc(d.time)}</span>${icon('clock', 18, 'pb-clock')}</button>
            </div>
            <label class="form-row"><span class="form-label">备注</span><input type="text" name="note" value="${esc(d.note)}" maxlength="80" placeholder="可不填" autocomplete="off"></label>
            <div class="form-row readonly" aria-label="记录时间，自动生成，不可手动修改"><span class="form-label">记录时间</span><span class="readonly-value" id="tx-recorded">${esc(recordedText)}</span></div>
          </div>
        </div>
        <div class="sheet-foot">${deleteBtn}<button type="submit" class="btn btn-primary">保存</button></div>
      </form>
    </div>
  </div>`;
}

function setTxType(type) {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx' || layer.draft.type === type) return;
  layer.draft.type = type;
  const first = categoriesOfType(type)[0];
  layer.draft.categoryId = first ? first.id : '';
  layerEl.querySelectorAll('[data-action="tx-type"]').forEach((btn) => {
    const on = btn.dataset.type === type;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const grid = document.getElementById('tx-cats');
  if (grid) grid.innerHTML = txCategoryButtons(type, layer.draft.categoryId);
  const error = document.getElementById('tx-error');
  if (error) error.hidden = true;
}

function pickTxCategory(btn) {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx') return;
  layer.draft.categoryId = btn.dataset.id;
  layerEl.querySelectorAll('#tx-cats .cat-pick').forEach((b) => {
    const on = b === btn;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const error = document.getElementById('tx-error');
  if (error) error.hidden = true;
}

function openTxAccountPicker() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx') return;
  openAccountPicker({ value: layer.draft.accountId, onPick: (id) => {
    if (state.layer !== layer || !accMap.has(id)) return;
    layer.draft.accountId = id;
    const btn = document.getElementById('tx-account-btn');
    if (btn) btn.innerHTML = txAccountButtonInner(accById(id));
  } });
}

function openTxDatePicker() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx') return;
  openCalendarPicker({ value: layer.draft.date, onPick: (iso) => {
    if (state.layer !== layer || !iso) return;
    layer.draft.date = iso;
    const btn = document.getElementById('tx-date-btn');
    if (btn) { const val = btn.querySelector('.pb-value'); if (val) val.textContent = formatDateLong(iso); }
  } });
}

function openTxTimePicker() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx') return;
  openTimePicker({ value: layer.draft.time, onPick: (hm) => {
    if (state.layer !== layer || !/^\d{2}:\d{2}$/.test(hm)) return;
    layer.draft.time = hm;
    const input = document.getElementById('tx-time');
    if (input) input.value = hm;
    const btn = document.getElementById('tx-time-btn');
    if (btn) { const val = btn.querySelector('.pb-value'); if (val) val.textContent = hm; }
  } });
}

function showTxError(message) { const error = document.getElementById('tx-error'); if (error) { error.textContent = message; error.hidden = false; } }

async function handleTxSubmit(form) {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx') return;
  const d = layer.draft;
  const isEdit = !!layer.txId;
  const fd = new FormData(form);
  const amount = parseAmount(String(fd.get('amount') || ''));
  if (amount === null) { showTxError('请输入正确的金额'); const input = document.getElementById('tx-amount'); if (input) input.focus(); return; }
  const cat = catMap.get(d.categoryId);
  if (!cat || cat.type !== d.type) { showTxError('请选择分类'); return; }
  const accountId = d.accountId;
  if (!accMap.has(accountId)) { showTxError('请选择账户'); return; }
  const dateStr = d.date;
  const timeStr = String(fd.get('time') || '');
  const dt = combineDateTime(dateStr, timeStr);
  if (!dt) { showTxError('请填写正确的日期和时间'); return; }
  if (dateStr === d.initialDate && timeStr === d.initialTime) dt.setSeconds(d.initialSeconds, 0);
  else dt.setSeconds(0, 0);
  dt.setMilliseconds(0);
  const note = String(fd.get('note') || '').trim().slice(0, 80);
  const now = Date.now();
  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (isEdit) {
      const index = state.transactions.findIndex((t) => t.id === layer.txId);
      if (index < 0) { closeLayer(); showToast('记录不存在'); renderView({ preserveScroll: true }); return; }
      const old = state.transactions[index];
      const updated = { ...old, type: d.type, amount, categoryId: d.categoryId, accountId, time: dt.getTime(), note, createdAt: old.createdAt, updatedAt: now };
      await putTransaction(updated);
      state.transactions[index] = updated;
      closeLayer();
      showToast('已保存');
      renderView({ preserveScroll: true });
    } else {
      const tx = { id: uid('tx'), type: d.type, amount, categoryId: d.categoryId, accountId, time: dt.getTime(), note, createdAt: now, updatedAt: now };
      await putTransaction(tx);
      state.transactions.push(tx);
      state.view = 'ledger';
      state.ledgerMonth = startOfMonth(dt);
      state.filters = DEFAULT_FILTERS();
      closeLayer();
      showToast('已保存');
      renderView();
    }
  } catch (err) {
    console.error(err);
    if (submitBtn) submitBtn.disabled = false;
    showTxError('保存失败，请重试');
  }
}

function requestDeleteTx() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'tx' || !layer.txId) return;
  const tx = state.transactions.find((t) => t.id === layer.txId);
  if (!tx) return;
  openDialog({
    title: '删除这笔记录？', message: '将删除「' + catById(tx.categoryId).name + '」的这笔记录，删除后无法恢复。', confirmLabel: '删除', danger: true,
    onConfirm: async () => {
      await dbDeleteTransaction(tx.id);
      state.transactions = state.transactions.filter((t) => t.id !== tx.id);
      closeLayer();
      showToast('已删除');
      renderView({ preserveScroll: true });
    },
  });
}

/* ---------- 明细 / 统计 / 图表筛选 ---------- */

function filterDefaultsFor(target) {
  return target === 'ledger' ? DEFAULT_FILTERS() : DEFAULT_ANALYSIS_FILTERS();
}

function openFilterSheet(target = 'ledger') {
  const t = ['ledger', 'stats', 'charts'].includes(target) ? target : 'ledger';
  const source = t === 'ledger' ? state.filters : t === 'stats' ? state.statsFilters : state.chartFilters;
  state.layer = { kind: 'filter', target: t, draft: { ...filterDefaultsFor(t), ...source } };
  renderLayer();
}

function categoryFilterOptions(draft) {
  // 统计/图表筛选没有类型条件（draft.type 缺省），此时分类应按全部收支分类列出。
  const typeFilter = draft.type === 'expense' || draft.type === 'income' ? draft.type : 'all';
  const cats = typeFilter === 'all'
    ? [...state.categories].sort((a, b) => (a.type === b.type ? sortByOrder(a, b) : (a.type === 'expense' ? -1 : 1)))
    : state.categories.filter((c) => c.type === typeFilter).sort(sortByOrder);
  const option = (c) => `<option value="${esc(c.id)}"${draft.categoryId === c.id ? ' selected' : ''}>${esc(c.name)}${c.archived ? '（已停用）' : ''}</option>`;
  if (typeFilter !== 'all') return `<option value="all"${draft.categoryId === 'all' ? ' selected' : ''}>全部分类</option>` + cats.map(option).join('');
  const expense = cats.filter((c) => c.type === 'expense').map(option).join('');
  const income = cats.filter((c) => c.type === 'income').map(option).join('');
  return `<option value="all"${draft.categoryId === 'all' ? ' selected' : ''}>全部分类</option><optgroup label="支出分类">${expense}</optgroup><optgroup label="收入分类">${income}</optgroup>`;
}

function accountFilterOptions(draft) {
  let html = `<option value="all"${draft.accountId === 'all' ? ' selected' : ''}>全部账户</option>`;
  for (const { account, children } of accountTree()) {
    html += `<option value="${esc(account.id)}"${draft.accountId === account.id ? ' selected' : ''}>${esc(account.name)}</option>`;
    for (const child of children) html += `<option value="${esc(child.id)}"${draft.accountId === child.id ? ' selected' : ''}>　└ ${esc(child.name)}</option>`;
  }
  return html;
}

function filterDateGroupHtml(label, fromField, toField, d) {
  const from = d[fromField];
  const to = d[toField];
  const clearBtn = from || to ? `<button type="button" class="text-btn" data-action="filter-date-clear" data-from="${fromField}" data-to="${toField}">清除</button>` : '';
  return `<div class="filter-group">
    <div class="filter-date-head"><span class="filter-label">${label}</span>${clearBtn}</div>
    <div class="date-range">
      <button type="button" class="date-picker-btn${from ? '' : ' is-empty'}" data-action="filter-date-pick" data-field="${fromField}">${icon('calendar', 16)}<span class="dp-label">${esc(from || '开始日期')}</span></button>
      <span class="range-sep">至</span>
      <button type="button" class="date-picker-btn${to ? '' : ' is-empty'}" data-action="filter-date-pick" data-field="${toField}">${icon('calendar', 16)}<span class="dp-label">${esc(to || '结束日期')}</span></button>
    </div>
  </div>`;
}

function layerFilter(layer) {
  const d = layer.draft;
  const includeType = layer.target === 'ledger';
  if (includeType) d.type = ['all', 'expense', 'income'].includes(d.type) ? d.type : 'all';
  if (d.categoryId !== 'all') {
    const c = catMap.get(d.categoryId);
    if (!c || (includeType && d.type !== 'all' && c.type !== d.type)) d.categoryId = 'all';
  }
  if (d.accountId !== 'all' && !accMap.has(d.accountId)) d.accountId = 'all';
  const typeGroup = includeType
    ? `<div class="filter-group"><span class="filter-label">类型</span><div class="segmented stretch" role="group" aria-label="收支类型">
        ${[['all', '全部'], ['expense', '支出'], ['income', '收入']].map(([value, label]) => `<button type="button" class="${d.type === value ? 'active' : ''}" data-action="filter-type" data-value="${value}" aria-pressed="${d.type === value}">${label}</button>`).join('')}
      </div></div>` : '';
  const title = layer.target === 'ledger' ? '筛选' : layer.target === 'charts' ? '筛选图表' : '筛选统计';
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead(title)}
      <div class="sheet-body">
        ${typeGroup}
        <div class="filter-group">
          <span class="filter-label">分类</span>
          <div class="select-field"><select id="filter-cat" aria-label="分类">${categoryFilterOptions(d)}</select>${icon('chevron-down', 16)}</div>
        </div>
        <div class="filter-group">
          <span class="filter-label">账户</span>
          <div class="select-field"><select id="filter-account" aria-label="账户">${accountFilterOptions(d)}</select>${icon('chevron-down', 16)}</div>
        </div>
        ${filterDateGroupHtml('记账日期', 'dateFrom', 'dateTo', d)}
        ${filterDateGroupHtml('记录日期', 'recordedFrom', 'recordedTo', d)}
      </div>
      <div class="sheet-foot"><button type="button" class="btn btn-outline" data-action="filter-reset">重置</button><button type="button" class="btn btn-primary" data-action="filter-apply">应用</button></div>
    </div>
  </div>`;
}
/* ---------- 分类管理 ---------- */

function openCategories(tab = 'expense') {
  state.layer = { kind: 'categories', tab: tab === 'income' ? 'income' : 'expense' };
  renderLayer();
}

function layerCategories(layer) {
  const tab = layer.tab === 'income' ? 'income' : 'expense';
  const usage = new Map();
  for (const tx of state.transactions) usage.set(tx.categoryId, (usage.get(tx.categoryId) || 0) + 1);
  const list = state.categories.filter((c) => c.type === tab).sort(sortByOrder);
  const rows = list.map((c) => {
    const used = usage.get(c.id) || 0;
    const color = safeColor(c.color);
    return `<li class="manage-row${c.archived ? ' is-archived' : ''}">
      <span class="cat-tile" style="color:${color};background:${color}1f">${icon(c.icon, 20)}</span>
      <div class="manage-info">
        <span class="manage-name">${esc(c.name)}${c.archived ? `<em>已停用</em>` : ''}</span>
        <span class="manage-sub">${used > 0 ? used + ' 笔记录' : '未使用'}</span>
      </div>
      <div class="manage-actions">
        <button type="button" class="text-btn" data-action="cat-edit" data-id="${esc(c.id)}">编辑</button>
        <button type="button" class="text-btn" data-action="cat-toggle" data-id="${esc(c.id)}">${c.archived ? '启用' : '停用'}</button>
        <button type="button" class="text-btn danger" data-action="cat-delete" data-id="${esc(c.id)}">删除</button>
      </div>
    </li>`;
  }).join('');
  const tabs = `<div class="sheet-tabs"><div class="segmented stretch" role="group" aria-label="分类类型">
    <button type="button" class="${tab === 'expense' ? 'active' : ''}" data-action="cat-tab" data-tab="expense" aria-pressed="${tab === 'expense'}">支出分类</button>
    <button type="button" class="${tab === 'income' ? 'active' : ''}" data-action="cat-tab" data-tab="income" aria-pressed="${tab === 'income'}">收入分类</button>
  </div></div>`;
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead('分类管理')}
      ${tabs}
      <div class="sheet-body"><ul class="manage-list">${rows || `<li class="manage-sub" style="padding:16px 0">暂无分类</li>`}</ul></div>
      <div class="sheet-foot"><button type="button" class="btn btn-primary btn-block" data-action="cat-add">${icon('plus', 18)}新增${tab === 'expense' ? '支出' : '收入'}分类</button></div>
    </div>
  </div>`;
}

function openCategoryForm(mode, id = null, tab = 'expense') {
  let catType = tab === 'income' ? 'income' : 'expense';
  let catId = null;
  if (mode === 'edit') {
    const cat = catMap.get(id);
    if (!cat) return;
    catType = cat.type;
    catId = id;
  }
  state.layer = { kind: 'cat-form', mode: mode === 'edit' ? 'edit' : 'add', catId, catType };
  renderLayer();
  requestAnimationFrame(() => { const input = document.getElementById('cat-name'); if (input) input.focus({ preventScroll: true }); });
}

function layerCategoryForm(layer) {
  const isEdit = layer.mode === 'edit';
  const cat = isEdit ? catMap.get(layer.catId) : null;
  if (isEdit && !cat) return '';
  const type = isEdit ? cat.type : layer.catType;
  const currentIcon = CATEGORY_ICONS.includes(cat && cat.icon) ? cat.icon : 'other';
  const fallbackColor = COLORS[state.categories.filter((c) => c.type === type).length % COLORS.length];
  const currentColor = cat && COLORS.includes(cat.color) ? cat.color : fallbackColor;
  const iconButtons = CATEGORY_ICONS.map((name) => {
    const active = name === currentIcon;
    const label = ICON_LABELS[name] || name;
    return `<button type="button" class="pick-btn${active ? ' active' : ''}" data-action="pick-icon" data-value="${name}" aria-label="${esc(label)}" aria-pressed="${active}" title="${esc(label)}">${icon(name, 22)}</button>`;
  }).join('');
  const colorButtons = COLORS.map((color) => {
    const active = color.toLowerCase() === currentColor.toLowerCase();
    return `<button type="button" class="color-swatch${active ? ' active' : ''}" style="--swatch:${color}" data-action="pick-color" data-value="${color}" aria-label="颜色 ${color}" aria-pressed="${active}"></button>`;
  }).join('');
  const title = isEdit ? '编辑分类' : (type === 'expense' ? '新增支出分类' : '新增收入分类');
  return `<div class="overlay">
    <div class="sheet sheet-tall" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead(title)}
      <form id="cat-form" class="sheet-form" novalidate>
        <div class="sheet-body">
          <div class="form-field">
            <label class="field-label" for="cat-name">名称</label>
            <input id="cat-name" class="text-input" type="text" name="name" maxlength="12" placeholder="如：咖啡" value="${esc(cat ? cat.name : '')}" autocomplete="off">
          </div>
          <p class="form-error" id="cat-error" role="alert" hidden style="margin:-12px 0 14px"></p>
          <div class="form-field">
            <span class="field-label">图标</span>
            <div class="icon-picker" role="group" aria-label="选择图标">${iconButtons}</div>
            <input type="hidden" name="icon" value="${currentIcon}">
          </div>
          <div class="form-field">
            <span class="field-label">颜色</span>
            <div class="color-picker" role="group" aria-label="选择颜色">${colorButtons}</div>
            <input type="hidden" name="color" value="${currentColor}">
          </div>
        </div>
        <div class="sheet-foot">
          <button type="button" class="btn btn-outline" data-action="cat-cancel">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存' : '添加'}</button>
        </div>
      </form>
    </div>
  </div>`;
}

function pickFormOption(btn, groupAction, inputName) {
  const wrap = btn.parentElement;
  if (!wrap) return;
  wrap.querySelectorAll('[data-action="' + groupAction + '"]').forEach((b) => {
    const on = b === btn;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const form = btn.closest('form');
  if (form) {
    const input = form.querySelector('input[name="' + inputName + '"]');
    if (input) input.value = btn.dataset.value;
  }
}

async function handleCategorySubmit(form) {
  const layer = state.layer;
  if (!layer || layer.kind !== 'cat-form') return;
  const isEdit = layer.mode === 'edit';
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  const error = document.getElementById('cat-error');
  const fail = (message) => { if (error) { error.textContent = message; error.hidden = false; } };
  if (!name) { fail('请输入分类名称'); const el = document.getElementById('cat-name'); if (el) el.focus(); return; }
  if (name.length > 12) { fail('名称最多 12 个字'); return; }
  const duplicate = state.categories.some((c) => c.type === layer.catType && c.id !== layer.catId && c.name.toLowerCase() === name.toLowerCase());
  if (duplicate) { fail('已有同名分类'); return; }
  const iconName = CATEGORY_ICONS.includes(String(fd.get('icon'))) ? String(fd.get('icon')) : 'other';
  const color = COLORS.includes(String(fd.get('color'))) ? String(fd.get('color')) : COLORS[0];
  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (isEdit) {
      const cat = catMap.get(layer.catId);
      if (!cat) { openCategories(layer.catType); return; }
      const updated = { ...cat, name, icon: iconName, color };
      await putCategory(updated);
      const i = state.categories.findIndex((c) => c.id === cat.id);
      if (i >= 0) state.categories[i] = updated;
      rebuildLookups();
      showToast('已保存');
      openCategories(layer.catType);
    } else {
      const maxOrder = state.categories.reduce((max, c) => Math.max(max, Number.isFinite(c.order) ? c.order : 0), -1);
      const cat = { id: uid('cat'), name, type: layer.catType, icon: iconName, color, order: maxOrder + 1, archived: false };
      await putCategory(cat);
      state.categories.push(cat);
      rebuildLookups();
      showToast('已添加');
      openCategories(layer.catType);
    }
  } catch (err) {
    console.error(err);
    if (submitBtn) submitBtn.disabled = false;
    fail('保存失败，请重试');
  }
}

async function toggleCategory(id) {
  const cat = catMap.get(id);
  if (!cat) return;
  if (!cat.archived) {
    const activeCount = state.categories.filter((c) => c.type === cat.type && !c.archived).length;
    if (activeCount <= 1) { showToast('至少保留一个可用分类'); return; }
  }
  const updated = { ...cat, archived: !cat.archived };
  try {
    await putCategory(updated);
    const i = state.categories.findIndex((c) => c.id === id);
    if (i >= 0) state.categories[i] = updated;
    rebuildLookups();
    if (state.layer && state.layer.kind === 'categories') renderLayer();
    showToast(updated.archived ? '已停用' : '已启用');
  } catch (err) { console.error(err); showToast('操作失败，请重试'); }
}

function requestDeleteCategory(id) {
  const cat = catMap.get(id);
  if (!cat) return;
  const used = state.transactions.filter((t) => t.categoryId === id).length;
  if (used > 0) { showToast('已有 ' + used + ' 笔记录，可改为停用'); return; }
  if (!cat.archived) {
    const activeCount = state.categories.filter((c) => c.type === cat.type && !c.archived).length;
    if (activeCount <= 1) { showToast('至少保留一个可用分类'); return; }
  }
  openDialog({
    title: '删除分类', message: '确定删除「' + cat.name + '」吗？', confirmLabel: '删除', danger: true,
    onConfirm: async () => {
      await dbDeleteCategory(id);
      state.categories = state.categories.filter((c) => c.id !== id);
      rebuildLookups();
      if (state.layer && state.layer.kind === 'categories') renderLayer();
      showToast('已删除');
    },
  });
}

/* ---------- 账户管理（支持一级子账户） ---------- */

function openAccounts() { state.layer = { kind: 'accounts' }; renderLayer(); }

function layerAccounts() {
  const usage = new Map();
  for (const tx of state.transactions) usage.set(tx.accountId, (usage.get(tx.accountId) || 0) + 1);
  const rows = [];
  for (const { account: p, children } of accountTree()) {
    const used = usage.get(p.id) || 0;
    const psub = (used > 0 ? used + ' 笔记录' : '未使用') + (children.length ? ' · ' + children.length + ' 个子账户' : '');
    rows.push(`<li class="manage-row">
      <span class="acc-tile">${icon(ACCOUNT_ICONS.includes(p.kind) ? p.kind : 'other', 20)}</span>
      <div class="manage-info"><span class="manage-name">${esc(p.name)}</span><span class="manage-sub">${psub}</span></div>
      <div class="manage-actions">
        <button type="button" class="text-btn" data-action="acc-edit" data-id="${esc(p.id)}">编辑</button>
        <button type="button" class="text-btn add-sub" data-action="acc-add-child" data-id="${esc(p.id)}" aria-label="给${esc(p.name)}添加子账户">+子账户</button>
        <button type="button" class="text-btn danger" data-action="acc-delete" data-id="${esc(p.id)}">删除</button>
      </div>
    </li>`);
    for (const c of children) {
      const cu = usage.get(c.id) || 0;
      rows.push(`<li class="manage-row is-child">
        <span class="acc-tile">${icon(ACCOUNT_ICONS.includes(c.kind) ? c.kind : 'other', 19)}</span>
        <div class="manage-info"><span class="manage-name">${esc(c.name)}</span><span class="manage-sub">${cu > 0 ? cu + ' 笔记录' : '未使用'} · 子账户</span></div>
        <div class="manage-actions">
          <button type="button" class="text-btn" data-action="acc-edit" data-id="${esc(c.id)}">编辑</button>
          <button type="button" class="text-btn danger" data-action="acc-delete" data-id="${esc(c.id)}">删除</button>
        </div>
      </li>`);
    }
  }
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead('账户管理')}
      <div class="sheet-body"><ul class="manage-list">${rows.join('') || `<li class="manage-sub" style="padding:16px 0">暂无账户</li>`}</ul></div>
      <div class="sheet-foot"><button type="button" class="btn btn-primary btn-block" data-action="acc-add">${icon('plus', 18)}新增账户</button></div>
    </div>
  </div>`;
}

function openAccountForm(mode, id = null, parentId = null) {
  let acc = null;
  let parent = null;
  if (mode === 'edit') {
    acc = accMap.get(id);
    if (!acc) return;
    parent = acc.parentId ? accMap.get(acc.parentId) : null;
  } else if (mode === 'add-child') {
    parent = accMap.get(parentId);
    if (!parent || parent.parentId) return;
  }
  state.layer = { kind: 'acc-form', mode: mode === 'edit' ? 'edit' : (mode === 'add-child' ? 'add-child' : 'add'), accId: acc ? acc.id : null, parentId: parent ? parent.id : null };
  renderLayer();
  requestAnimationFrame(() => { const input = document.getElementById('acc-name'); if (input) input.focus({ preventScroll: true }); });
}

function layerAccountForm(layer) {
  const isEdit = layer.mode === 'edit';
  const isChildNew = layer.mode === 'add-child';
  const acc = isEdit ? accMap.get(layer.accId) : null;
  if (isEdit && !acc) return '';
  const parentId = isEdit ? acc.parentId : (isChildNew ? layer.parentId : null);
  const parent = parentId ? accMap.get(parentId) : null;
  if (isChildNew && (!parent || parent.parentId)) return '';
  const rawKind = acc ? acc.kind : (parent ? parent.kind : 'other');
  const currentKind = ACCOUNT_ICONS.includes(rawKind) ? rawKind : 'other';
  const title = isEdit ? '编辑账户' : (isChildNew ? '新增子账户' : '新增账户');
  const iconButtons = ACCOUNT_ICONS.map((name) => {
    const active = name === currentKind;
    const label = ICON_LABELS[name] || name;
    return `<button type="button" class="pick-btn${active ? ' active' : ''}" data-action="pick-icon" data-value="${name}" aria-label="${esc(label)}" aria-pressed="${active}" title="${esc(label)}">${icon(name, 22)}</button>`;
  }).join('');
  let parentField = '';
  if (isEdit && acc.parentId) {
    const options = accountsSorted().filter((a) => !a.parentId && a.id !== acc.id).map((a) =>
      `<option value="${esc(a.id)}"${a.id === acc.parentId ? ' selected' : ''}>${esc(a.name)}</option>`
    ).join('');
    parentField = `<div class="form-field"><label class="field-label" for="acc-parent">所属主账户</label><div class="select-field in-form"><select id="acc-parent" name="parentId" class="text-select" aria-label="所属主账户"><option value="">独立主账户（无父账户）</option>${options}</select>${icon('chevron-down', 16)}</div></div>`;
  } else if (isChildNew && parent) {
    parentField = `<div class="form-field"><span class="field-label">所属主账户</span><div class="static-field"><span class="acc-tile">${icon(ACCOUNT_ICONS.includes(parent.kind) ? parent.kind : 'other', 17)}</span><span>${esc(parent.name)}</span></div></div>`;
  }
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead(title)}
      <form id="acc-form" class="sheet-form" novalidate>
        <div class="sheet-body">
          <div class="form-field">
            <label class="field-label" for="acc-name">名称</label>
            <input id="acc-name" class="text-input" type="text" name="name" maxlength="12" placeholder="${isChildNew ? '如：招行卡' : '如：招商银行'}" value="${esc(acc ? acc.name : '')}" autocomplete="off">
          </div>
          <p class="form-error" id="acc-error" role="alert" hidden style="margin:-12px 0 14px"></p>
          ${parentField}
          <div class="form-field">
            <span class="field-label">图标${isChildNew ? '（默认与主账户相同）' : ''}</span>
            <div class="icon-picker" role="group" aria-label="选择图标">${iconButtons}</div>
            <input type="hidden" name="kind" value="${currentKind}">
          </div>
        </div>
        <div class="sheet-foot">
          <button type="button" class="btn btn-outline" data-action="acc-cancel">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存' : '添加'}</button>
        </div>
      </form>
    </div>
  </div>`;
}

async function handleAccountSubmit(form) {
  const layer = state.layer;
  if (!layer || layer.kind !== 'acc-form') return;
  const isEdit = layer.mode === 'edit';
  const isChildNew = layer.mode === 'add-child';
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  const error = document.getElementById('acc-error');
  const fail = (message) => { if (error) { error.textContent = message; error.hidden = false; } };
  if (!name) { fail('请输入账户名称'); const el = document.getElementById('acc-name'); if (el) el.focus(); return; }
  if (name.length > 12) { fail('名称最多 12 个字'); return; }
  const duplicate = state.accounts.some((a) => a.id !== layer.accId && a.name.toLowerCase() === name.toLowerCase());
  if (duplicate) { fail('已有同名账户'); return; }
  const kind = ACCOUNT_ICONS.includes(String(fd.get('kind'))) ? String(fd.get('kind')) : 'other';
  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (isEdit) {
      const acc = accMap.get(layer.accId);
      if (!acc) { openAccounts(); return; }
      let newParentId = acc.parentId || null;
      if (acc.parentId) {
        const raw = String(fd.get('parentId') || '');
        if (raw) {
          const target = accMap.get(raw);
          if (!target || target.parentId || target.id === acc.id) { if (submitBtn) submitBtn.disabled = false; fail('所选主账户无效'); return; }
          newParentId = raw;
        } else newParentId = null;
      }
      const updated = { ...acc, name, kind, parentId: newParentId };
      if ((acc.parentId || null) !== newParentId) {
        const siblings = state.accounts.filter((a) => a.id !== acc.id && (a.parentId || null) === newParentId);
        updated.order = siblings.reduce((max, a) => Math.max(max, Number.isFinite(a.order) ? a.order : 0), -1) + 1;
      }
      await putAccount(updated);
      const i = state.accounts.findIndex((a) => a.id === acc.id);
      if (i >= 0) state.accounts[i] = updated;
      rebuildLookups();
      showToast('已保存');
      openAccounts();
    } else {
      let parentId = null;
      if (isChildNew) {
        const parent = accMap.get(layer.parentId);
        if (!parent || parent.parentId) { if (submitBtn) submitBtn.disabled = false; fail('所属主账户无效'); return; }
        parentId = parent.id;
      }
      const siblings = state.accounts.filter((a) => (a.parentId || null) === parentId);
      const maxOrder = siblings.reduce((max, a) => Math.max(max, Number.isFinite(a.order) ? a.order : 0), -1);
      const acc = { id: uid('acc'), name, kind, order: maxOrder + 1, parentId };
      await putAccount(acc);
      state.accounts.push(acc);
      rebuildLookups();
      showToast('已添加');
      openAccounts();
    }
  } catch (err) {
    console.error(err);
    if (submitBtn) submitBtn.disabled = false;
    fail('保存失败，请重试');
  }
}

function requestDeleteAccount(id) {
  const acc = accMap.get(id);
  if (!acc) return;
  const children = state.accounts.filter((a) => a.parentId === id);
  if (children.length) { showToast('请先删除或移走它的 ' + children.length + ' 个子账户'); return; }
  const used = state.transactions.filter((t) => t.accountId === id).length;
  if (used > 0) { showToast('已有 ' + used + ' 笔记录使用该账户'); return; }
  if (state.accounts.length <= 1) { showToast('至少保留一个账户'); return; }
  openDialog({
    title: '删除账户', message: '确定删除「' + acc.name + '」吗？', confirmLabel: '删除', danger: true,
    onConfirm: async () => {
      await dbDeleteAccount(id);
      state.accounts = state.accounts.filter((a) => a.id !== id);
      rebuildLookups();
      if (state.layer && state.layer.kind === 'accounts') renderLayer();
      showToast('已删除');
    },
  });
}

/* ---------- 背景图片弹层 ---------- */

function layerBackground() {
  const bg = state.background;
  let content;
  let footer;
  if (bg && bg.url) {
    content = `<div class="bg-preview"><img src="${esc(bg.url)}" alt="当前背景预览"></div>
      <p class="bg-meta">${esc(bg.name || '自定义图片')} · ${bg.width} × ${bg.height} · ${formatBytes(bg.bytes)}</p>`;
    footer = `<button type="button" class="btn btn-outline-danger" data-action="remove-background">移除背景</button><button type="button" class="btn btn-primary" data-action="pick-background">更换图片</button>`;
  } else {
    content = `<div class="bg-empty">${icon('image', 30)}<span>选择一张照片作为应用底图</span></div>`;
    footer = `<button type="button" class="btn btn-primary" data-action="pick-background">选择图片</button>`;
  }
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead('背景图片')}
      <div class="sheet-body">
        ${content}
        <p class="sheet-note">图片只保存在本机，不会上传，也不包含在 JSON 备份中。界面会叠加一层柔和底色，保证文字清晰。</p>
      </div>
      <div class="sheet-foot">${footer}</div>
    </div>
  </div>`;
}

/* ---------- 导入预览 ---------- */

function layerImportJson(layer) {
  const b = layer.backup;
  const d = b.data;
  const when = b.exportedAt ? formatDateTimeCN(Date.parse(b.exportedAt)) : '未知';
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead('导入备份')}
      <div class="sheet-body">
        <p class="sheet-lead">备份时间：${esc(when)}</p>
        <div class="preview-stats">
          <div><b>${d.transactions.length}</b><span>笔记录</span></div>
          <div><b>${d.categories.length}</b><span>个分类</span></div>
          <div><b>${d.accounts.length}</b><span>个账户</span></div>
        </div>
        <p class="sheet-note">合并：保留现有数据，只补充备份中缺少的记录。</p>
        <p class="sheet-note">覆盖：用备份替换当前全部数据，不可撤销。</p>
      </div>
      <div class="sheet-foot">
        <button type="button" class="btn btn-primary" data-action="import-json-merge">合并导入</button>
        <button type="button" class="btn btn-outline-danger" data-action="import-json-overwrite">覆盖恢复</button>
      </div>
    </div>
  </div>`;
}

function layerImportCsv(layer) {
  const a = layer.analysis;
  const newCats = a.newCategories.length
    ? `<p class="sheet-note">将新建分类：${esc(a.newCategories.map((c) => c.name + (c.type === 'income' ? '（收入）' : '（支出）')).join('、'))}</p>` : '';
  const newAccs = a.newAccounts.length ? `<p class="sheet-note">将新建账户：${esc(a.newAccounts.map((x) => x.name).join('、'))}</p>` : '';
  const errors = a.errors.length
    ? `<div class="error-list"><b>未能导入的行</b><ul>${a.errors.slice(0, 8).map((e) => `<li>第 ${e.line} 行：${esc(e.message)}</li>`).join('')}${a.errors.length > 8 ? `<li>另有 ${a.errors.length - 8} 行未列出</li>` : ''}</ul></div>`
    : '';
  const btnLabel = a.rows.length ? '导入 ' + a.rows.length + ' 笔' : '没有可导入记录';
  return `<div class="overlay">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      ${sheetHead('导入 CSV')}
      <div class="sheet-body">
        <p class="sheet-lead">${esc(layer.fileName || 'CSV 文件')}</p>
        <div class="preview-stats">
          <div><b>${a.rows.length}</b><span>可导入</span></div>
          <div><b>${a.duplicates.length}</b><span>重复跳过</span></div>
          <div><b>${a.errors.length}</b><span>格式错误</span></div>
        </div>
        ${newCats}${newAccs}${errors}
        <p class="sheet-note">记录会追加到现有账本；类型、金额、分类、账户、时间和备注完全相同的记录会被视为重复。记录时间列可省略，省略时按导入时刻生成。</p>
      </div>
      <div class="sheet-foot">
        <button type="button" class="btn btn-outline" data-action="close-layer">取消</button>
        <button type="button" class="btn btn-primary" data-action="import-csv-apply"${a.rows.length ? '' : ' disabled'}>${btnLabel}</button>
      </div>
    </div>
  </div>`;
}
/* ---------- 导出 ---------- */

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 给手机浏览器的下载管理器留足接管时间；备份文件很小，保留临时链接更久更稳。
  setTimeout(() => URL.revokeObjectURL(url), 600000);
}

async function deliverFile(file, preferShare) {
  if (preferShare && state.shareSupported) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return { method: 'share' };
    } catch (err) {
      if (err && err.name === 'AbortError') return { method: 'cancelled' };
      console.warn('系统分享不可用，改为下载', err);
      downloadFile(file);
      return { method: 'download', fallback: true };
    }
  }
  downloadFile(file);
  return { method: 'download' };
}

async function markBackupNow() {
  state.settings = { ...state.settings, lastBackupAt: Date.now() };
  try { await dbSaveSettings(state.settings); } catch (err) { console.error('保存备份时间失败', err); }
}

async function exportJson(preferShare) {
  try {
    const now = new Date();
    const backup = buildBackup(state, now);
    const file = new File([JSON.stringify(backup, null, 2)], '记账备份-' + formatDateISO(now) + '.json', { type: 'application/json' });
    const result = await deliverFile(file, preferShare);
    if (result.method === 'cancelled') return;
    await markBackupNow();
    if (result.method === 'share') showToast('备份已分享');
    else showToast(result.fallback ? '当前环境不支持分享，已改为下载' : '备份已下载');
    if (state.view === 'settings') renderView({ preserveScroll: true });
  } catch (err) { console.error(err); showToast('导出失败，请重试'); }
}

async function exportCsv(preferShare) {
  if (!state.transactions.length) { alertDialog('没有可导出的记录', '先记一笔，再导出表格。'); return; }
  try {
    const now = new Date();
    const csv = buildCSV(state.transactions, state.categories, state.accounts);
    const file = new File([csv], '记账记录-' + formatDateISO(now) + '.csv', { type: 'text/csv;charset=utf-8' });
    const result = await deliverFile(file, preferShare);
    if (result.method === 'cancelled') return;
    if (result.method === 'share') showToast('表格已分享');
    else showToast(result.fallback ? '当前环境不支持分享，已改为下载' : '表格已下载');
  } catch (err) { console.error(err); showToast('导出失败，请重试'); }
}

/* ---------- 导入 ---------- */

async function handleImportFile(file) {
  let text;
  try { text = await file.text(); }
  catch (err) { console.error(err); alertDialog('无法读取文件', '请确认文件存在且可以读取。'); return; }
  const name = file.name || '';
  const lower = name.toLowerCase();
  const cleaned = text.replace(/^\uFEFF/, '');
  const trimmed = cleaned.trimStart();
  try {
    if (lower.endsWith('.json') || (!lower.endsWith('.csv') && trimmed.startsWith('{'))) {
      let raw;
      try { raw = JSON.parse(cleaned); } catch (err) { alertDialog('无法导入', '文件不是有效的 JSON 备份。'); return; }
      const result = validateBackup(raw);
      if (!result.ok) { alertDialog('无法导入', result.error); return; }
      openLayer({ kind: 'import-json', backup: result.backup, fileName: name });
    } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || trimmed.startsWith('日期,')) {
      let analysis;
      try { analysis = analyzeCSVImport(text, { transactions: state.transactions, categories: state.categories, accounts: state.accounts }); }
      catch (err) { alertDialog('无法导入', err && err.message ? err.message : 'CSV 文件格式不正确。'); return; }
      openLayer({ kind: 'import-csv', analysis, fileName: name });
    } else {
      alertDialog('无法识别文件', '请选择本应用导出的 JSON 备份或 CSV 文件。');
    }
  } catch (err) { console.error(err); alertDialog('无法导入', '处理文件时出现问题，请检查文件格式。'); }
}

function resetAfterDataChange() {
  state.filters = DEFAULT_FILTERS();
  state.chartFilters = DEFAULT_ANALYSIS_FILTERS();
  state.statsFilters = DEFAULT_ANALYSIS_FILTERS();
  state.chartPick = { bars: null, line: null };
  state.chartsPeriod = 'month';
  state.chartsView = 'flow';
  state.chartsType = 'expense';
  state.chartZoom = 1;
  state.chartResetScroll = true;
  state.statsMode = 'month';
  state.statsAnchor = new Date();
  state.statsType = 'expense';
  state.statsView = 'flow';
  state.view = 'ledger';
  const latest = state.transactions.reduce((max, t) => Math.max(max, t.time), 0);
  state.ledgerMonth = startOfMonth(latest ? new Date(latest) : new Date());
}

async function applyJsonMerge() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'import-json') return;
  const d = layer.backup.data;
  const txIds = new Set(state.transactions.map((t) => t.id));
  const catIds = new Set(state.categories.map((c) => c.id));
  const accIds = new Set(state.accounts.map((a) => a.id));
  const newTxs = d.transactions.filter((t) => !txIds.has(t.id));
  const newCats = d.categories.filter((c) => !catIds.has(c.id));
  const newAccs = d.accounts.filter((a) => !accIds.has(a.id));
  const btn = layerEl.querySelector('[data-action="import-json-merge"]');
  if (btn) btn.disabled = true;
  try {
    if (newTxs.length || newCats.length || newAccs.length) {
      await putMany({ transactions: newTxs, categories: newCats, accounts: newAccs });
      state.transactions = [...state.transactions, ...newTxs];
      state.categories = [...state.categories, ...newCats];
      state.accounts = normalizeAccounts([...state.accounts, ...newAccs]);
      rebuildLookups();
    }
    closeLayer();
    const parts = [];
    if (newTxs.length) parts.push(newTxs.length + ' 笔记录');
    if (newCats.length) parts.push(newCats.length + ' 个分类');
    if (newAccs.length) parts.push(newAccs.length + ' 个账户');
    if (parts.length) {
      resetAfterDataChange();
      renderView();
      showToast('已合并 ' + parts.join('、'));
    } else {
      renderView({ preserveScroll: true });
      showToast('没有需要合并的新内容');
    }
  } catch (err) { console.error(err); if (btn) btn.disabled = false; showToast('导入失败，请重试'); }
}

function requestOverwriteBackup() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'import-json') return;
  openDialog({
    title: '覆盖恢复备份？', message: '当前全部记录、分类、账户和设置将被这份备份替换，且不可撤销。', confirmLabel: '覆盖恢复', danger: true,
    onConfirm: async () => {
      await replaceAllData(layer.backup.data);
      await reloadState();
      applyTheme();
      closeLayer();
      resetAfterDataChange();
      renderView();
      showToast('已恢复备份');
    },
  });
}

async function applyCsvImport() {
  const layer = state.layer;
  if (!layer || layer.kind !== 'import-csv') return;
  const a = layer.analysis;
  if (!a.rows.length) return;
  const btn = layerEl.querySelector('[data-action="import-csv-apply"]');
  if (btn) btn.disabled = true;
  const now = Date.now();
  let maxCatOrder = state.categories.reduce((max, c) => Math.max(max, Number.isFinite(c.order) ? c.order : 0), -1);
  let maxAccOrder = state.accounts.reduce((max, x) => Math.max(max, Number.isFinite(x.order) ? x.order : 0), -1);
  const catIndex = new Map(state.categories.map((c) => [JSON.stringify([c.type, String(c.name).trim()]), c]));
  const accIndex = new Map(state.accounts.map((x) => [String(x.name).trim(), x]));
  const createdCats = [];
  const createdAccs = [];
  for (const item of a.newCategories) {
    maxCatOrder += 1;
    const cat = { id: uid('cat'), name: item.name, type: item.type, icon: 'other', color: COLORS[maxCatOrder % COLORS.length], order: maxCatOrder, archived: false };
    createdCats.push(cat);
    catIndex.set(JSON.stringify([item.type, item.name.trim()]), cat);
  }
  for (const item of a.newAccounts) {
    maxAccOrder += 1;
    const acc = { id: uid('acc'), name: item.name, kind: 'other', order: maxAccOrder, parentId: null };
    createdAccs.push(acc);
    accIndex.set(item.name.trim(), acc);
  }
  const newTxs = [];
  try {
    for (const row of a.rows) {
      const c = catIndex.get(JSON.stringify([row.type, row.categoryName.trim()]));
      const x = accIndex.get(row.accountName.trim());
      if (!c || !x) throw new Error('导入数据映射失败');
      const created = Number.isFinite(row.recordedAt) ? row.recordedAt : now;
      newTxs.push({ id: uid('tx'), type: row.type, amount: row.amount, categoryId: c.id, accountId: x.id, time: row.time, note: row.note, createdAt: created, updatedAt: now });
    }
    await putMany({ transactions: newTxs, categories: createdCats, accounts: createdAccs });
    state.transactions = [...state.transactions, ...newTxs];
    state.categories = [...state.categories, ...createdCats];
    state.accounts = [...state.accounts, ...createdAccs];
    rebuildLookups();
    closeLayer();
    resetAfterDataChange();
    renderView();
    showToast('已导入 ' + newTxs.length + ' 笔记录');
  } catch (err) {
    console.error(err);
    if (btn) btn.disabled = false;
    showToast('导入失败，请重试');
  }
}

/* ---------- 背景图片（本机资源） ---------- */

const BACKGROUND_MAX_SIDE = 1920;

async function decodeBackgroundSource(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* 尝试 img 回退 */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

async function compressBackgroundImage(file) {
  if (!file) throw new Error('请选择图片文件。');
  const isImage = (file.type && file.type.startsWith('image/')) || (!file.type && /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name || ''));
  if (!isImage) throw new Error('请选择 JPG、PNG、WebP 等图片文件。');
  if (file.size > 40 * 1024 * 1024) throw new Error('图片超过 40 MB，请换一张小一些的。');
  let source;
  try { source = await decodeBackgroundSource(file); } catch (e) { throw new Error('无法读取这张图片，请换 JPG、PNG 或 WebP 格式。'); }
  const sourceW = source.width || source.naturalWidth || 0;
  const sourceH = source.height || source.naturalHeight || 0;
  if (!sourceW || !sourceH) { if (typeof source.close === 'function') source.close(); throw new Error('无法读取这张图片的尺寸。'); }
  const scale = Math.min(1, BACKGROUND_MAX_SIDE / Math.max(sourceW, sourceH));
  const width = Math.max(1, Math.round(sourceW * scale));
  const height = Math.max(1, Math.round(sourceH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const c2d = canvas.getContext('2d');
  if (!c2d) { if (typeof source.close === 'function') source.close(); throw new Error('当前浏览器无法处理图片。'); }
  c2d.fillStyle = '#F2F5F9';
  c2d.fillRect(0, 0, width, height);
  c2d.imageSmoothingEnabled = true;
  c2d.imageSmoothingQuality = 'high';
  c2d.drawImage(source, 0, 0, width, height);
  if (typeof source.close === 'function') source.close();
  let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.84));
  if (!blob || !blob.size) blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84));
  if (!blob || !blob.size) throw new Error('图片处理失败，请重试。');
  return { name: (file.name || '背景图片').slice(0, 80), mime: blob.type, blob, width, height, bytes: blob.size, updatedAt: Date.now() };
}

async function handleBackgroundFile(file) {
  if (!file) return;
  let data;
  try { data = await compressBackgroundImage(file); }
  catch (err) { console.warn('背景图片不可用', err); alertDialog('无法使用这张图片', err && err.message ? err.message : '请换一张图片重试。'); return; }
  try { await putAsset({ key: 'background', ...data }); await loadBackground(); }
  catch (err) { console.warn('保存背景失败', err); alertDialog('无法保存背景', '本地存储空间不足或暂不可用，请稍后重试。'); return; }
  renderView({ preserveScroll: true });
  if (state.layer && state.layer.kind === 'background') renderLayer();
  showToast('背景已设置');
}

async function requestRemoveBackground() {
  try { await deleteAsset('background'); }
  catch (err) { console.warn('移除背景失败', err); showToast('移除失败，请重试'); return; }
  revokeBackgroundUrl();
  state.background = null;
  applyBackground();
  closeLayer();
  renderView({ preserveScroll: true });
  showToast('已移除背景');
}

/* ---------- 设置与清除数据 ---------- */

async function setTheme(value) {
  if (!['system', 'light', 'dark'].includes(value)) return;
  state.settings = { ...state.settings, theme: value };
  try { await dbSaveSettings(state.settings); } catch (err) { console.error(err); showToast('设置保存失败'); }
  applyTheme();
  renderView({ preserveScroll: true });
}

async function toggleReminder() {
  state.settings = { ...state.settings, backupReminder: !state.settings.backupReminder };
  try { await dbSaveSettings(state.settings); } catch (err) { console.error(err); showToast('设置保存失败'); }
  renderView({ preserveScroll: true });
}

async function handleCurrencyChange(value) {
  const next = String(value || '').trim();
  if (!next || next.length > 3 || /\s/.test(next)) { showToast('货币符号需为 1 至 3 个非空白字符'); renderView({ preserveScroll: true }); return; }
  if (next === state.settings.currency) return;
  state.settings = { ...state.settings, currency: next };
  try { await dbSaveSettings(state.settings); } catch (err) { console.error(err); showToast('设置保存失败'); }
  renderView({ preserveScroll: true });
}

async function requestPersistentStorage() {
  await refreshStorageInfo(true);
  renderView({ preserveScroll: true });
  showToast(state.storage.persisted ? '已开启持久存储' : '浏览器暂未授予，可稍后再试');
}

function requestClearTransactions() {
  openDialog({
    title: '清除全部账目记录？',
    message: '将删除全部收支记录，但保留自定义分类、账户、主题、备份提醒和背景图片。此操作不可撤销，建议先导出备份。',
    confirmLabel: '清除记录', danger: true,
    onConfirm: async () => {
      await clearAllTransactions();
      state.transactions = [];
      state.filters = DEFAULT_FILTERS();
      state.statsFilters = DEFAULT_ANALYSIS_FILTERS();
      state.chartFilters = DEFAULT_ANALYSIS_FILTERS();
      state.chartPick = { bars: null, line: null };
      await refreshStorageInfo(false);
      showToast('已清除全部账目记录');
      renderView({ preserveScroll: true });
    },
  });
}

async function releaseLocalCaches() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith('jizhang.')) localStorage.removeItem(key);
    }
  } catch (e) { /* 忽略 */ }
  try {
    if (typeof caches !== 'undefined' && caches.keys) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('jizhang-')).map((k) => caches.delete(k)));
    }
  } catch (e) { /* 忽略 */ }
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch (e) { /* 忽略 */ }
}

function requestResetAll() {
  openDialog({
    title: '恢复初始状态？',
    message: '将删除全部记录、自定义分类、账户、偏好设置和背景图片，并清除本机 IndexedDB、应用相关的 localStorage 与离线缓存，恢复为初始状态。此操作不可撤销。',
    confirmLabel: '恢复初始状态', danger: true,
    onConfirm: async () => {
      revokeBackgroundUrl();
      state.background = null;
      applyBackground();
      await releaseLocalCaches();
      await resetDatabase();
      await reloadState();
      applyTheme();
      resetAfterDataChange();
      state.view = 'settings';
      await refreshStorageInfo(false);
      renderView();
      showToast('已恢复初始状态');
    },
  });
}

/* ---------- 统计导航 ---------- */

function shiftStats(direction) {
  const mode = state.statsMode;
  if (mode === 'custom') return;
  const a = state.statsAnchor;
  if (mode === 'day') state.statsAnchor = addDays(a, direction);
  else if (mode === 'week') state.statsAnchor = addDays(a, direction * 7);
  else if (mode === 'year') state.statsAnchor = new Date(a.getFullYear() + direction, 0, 1);
  else state.statsAnchor = addMonths(a, direction);
  renderView({ preserveScroll: true });
}
/* ---------- 事件处理 ---------- */

async function handleClick(e) {
  const timeInput = e.target.closest ? e.target.closest('input[type="time"]') : null;
  if (timeInput) {
    try { if (typeof timeInput.showPicker === 'function') timeInput.showPicker(); } catch (err) { /* 忽略 */ }
  }
  if (e.target.classList && e.target.classList.contains('picker-overlay')) { closePicker(); return; }
  const chartEl = e.target.closest ? e.target.closest('[data-chart]') : null;
  if (chartEl) { pickChartBucket(chartEl.dataset.chart, Number(chartEl.dataset.index)); return; }
  const el = e.target.closest ? e.target.closest('[data-action]') : null;
  if (!el) return;
  const action = el.dataset.action;
  const layer = state.layer;

  switch (action) {
    case 'go-view': {
      const view = el.dataset.view;
      if (!['ledger', 'charts', 'stats', 'settings'].includes(view)) return;
      state.view = view;
      if (view === 'settings') await refreshStorageInfo(false);
      renderView();
      break;
    }
    case 'add-tx': openTxForm(); break;
    case 'open-categories': openCategories(); break;
    case 'open-accounts': openAccounts(); break;
    case 'edit-tx': {
      const tx = state.transactions.find((t) => t.id === el.dataset.id);
      if (tx) openTxForm(tx);
      break;
    }
    case 'prev-month': state.ledgerMonth = startOfMonth(addMonths(state.ledgerMonth, -1)); renderView(); break;
    case 'next-month': {
      const next = startOfMonth(addMonths(state.ledgerMonth, 1));
      if (next.getTime() <= startOfMonth(new Date()).getTime()) { state.ledgerMonth = next; renderView(); }
      break;
    }
    case 'this-month': state.ledgerMonth = startOfMonth(new Date()); renderView(); break;
    case 'clear-filters': state.filters = DEFAULT_FILTERS(); renderView({ preserveScroll: true }); break;
    case 'filter-open': openFilterSheet(el.dataset.target || 'ledger'); break;
    case 'open-analysis-filter': openFilterSheet(el.dataset.target); break;
    case 'filter-type': {
      if (!layer || layer.kind !== 'filter') return;
      layer.draft.type = el.dataset.value;
      if (layer.draft.categoryId !== 'all') {
        const c = catMap.get(layer.draft.categoryId);
        if (!c || (layer.draft.type !== 'all' && c.type !== layer.draft.type)) layer.draft.categoryId = 'all';
      }
      renderLayer();
      break;
    }
    case 'filter-reset': {
      if (!layer || layer.kind !== 'filter') return;
      if (layer.target === 'ledger') state.filters = { ...DEFAULT_FILTERS(), q: state.filters.q };
      else if (layer.target === 'stats') state.statsFilters = DEFAULT_ANALYSIS_FILTERS();
      else { state.chartFilters = DEFAULT_ANALYSIS_FILTERS(); state.chartPick = { bars: null, line: null }; state.chartResetScroll = true; }
      closeLayer();
      renderView({ preserveScroll: true });
      break;
    }
    case 'filter-apply': {
      if (!layer || layer.kind !== 'filter') return;
      const catSelect = document.getElementById('filter-cat');
      const accSelect = document.getElementById('filter-account');
      if (catSelect) layer.draft.categoryId = catSelect.value;
      if (accSelect) layer.draft.accountId = accSelect.value;
      const d = layer.draft;
      const badRange = (a, b) => a && b && a > b;
      if (badRange(d.dateFrom, d.dateTo)) { showToast('记账日期的开始日期不能晚于结束日期'); return; }
      if (badRange(d.recordedFrom, d.recordedTo)) { showToast('记录日期的开始日期不能晚于结束日期'); return; }
      if (layer.target === 'ledger') {
        state.filters = { q: state.filters.q, type: d.type, categoryId: d.categoryId, accountId: d.accountId, dateFrom: d.dateFrom || '', dateTo: d.dateTo || '', recordedFrom: d.recordedFrom || '', recordedTo: d.recordedTo || '' };
      } else if (layer.target === 'stats') {
        state.statsFilters = { categoryId: d.categoryId, accountId: d.accountId, dateFrom: d.dateFrom || '', dateTo: d.dateTo || '', recordedFrom: d.recordedFrom || '', recordedTo: d.recordedTo || '' };
      } else {
        state.chartFilters = { categoryId: d.categoryId, accountId: d.accountId, dateFrom: d.dateFrom || '', dateTo: d.dateTo || '', recordedFrom: d.recordedFrom || '', recordedTo: d.recordedTo || '' };
        state.chartPick = { bars: null, line: null };
      }
      closeLayer();
      renderView({ preserveScroll: true });
      break;
    }
    case 'filter-date-pick': {
      if (!layer || layer.kind !== 'filter') return;
      const field = el.dataset.field;
      if (!['dateFrom', 'dateTo', 'recordedFrom', 'recordedTo'].includes(field)) return;
      openCalendarPicker({ value: layer.draft[field] || '', allowClear: true, clearLabel: '不限', onPick: (iso) => {
        if (state.layer !== layer) return;
        layer.draft[field] = iso || '';
        renderLayer();
      } });
      break;
    }
    case 'filter-date-clear': {
      if (!layer || layer.kind !== 'filter') return;
      if (el.dataset.from) layer.draft[el.dataset.from] = '';
      if (el.dataset.to) layer.draft[el.dataset.to] = '';
      renderLayer();
      break;
    }
    case 'close-layer': closeLayer(); break;
    case 'close-picker': closePicker(); break;
    case 'calendar-prev': shiftCalendar(-1); break;
    case 'calendar-next': shiftCalendar(1); break;
    case 'calendar-pick': chooseCalendarDate(el.dataset.date); break;
    case 'calendar-clear': chooseCalendarDate(null); break;
    case 'pick-account': chooseAccount(el.dataset.id); break;
    case 'tx-open-account': openTxAccountPicker(); break;
    case 'tx-open-date': openTxDatePicker(); break;
    case 'tx-open-time': openTxTimePicker(); break;
    case 'time-pick-hour': {
      if (!state.picker || state.picker.kind !== 'time') return;
      const hour = Number(el.dataset.value);
      if (Number.isInteger(hour) && hour >= 0 && hour <= 23) { state.picker.hour = hour; renderPicker(); }
      break;
    }
    case 'time-pick-minute': {
      if (!state.picker || state.picker.kind !== 'time') return;
      const minute = Number(el.dataset.value);
      if (Number.isInteger(minute) && minute >= 0 && minute <= 59) { state.picker.minute = minute; renderPicker(); }
      break;
    }
    case 'time-confirm': {
      if (!state.picker || state.picker.kind !== 'time') return;
      const chosen = String(state.picker.hour).padStart(2, '0') + ':' + String(state.picker.minute).padStart(2, '0');
      const onPick = state.picker.onPick;
      closePicker();
      if (typeof onPick === 'function') onPick(chosen);
      break;
    }
    case 'tx-type': setTxType(el.dataset.type); break;
    case 'pick-category': pickTxCategory(el); break;
    case 'tx-delete': requestDeleteTx(); break;
    case 'cat-tab': openCategories(el.dataset.tab); break;
    case 'cat-add': openCategoryForm('add', null, layer && layer.kind === 'categories' ? layer.tab : 'expense'); break;
    case 'cat-edit': openCategoryForm('edit', el.dataset.id); break;
    case 'cat-toggle': await toggleCategory(el.dataset.id); break;
    case 'cat-delete': requestDeleteCategory(el.dataset.id); break;
    case 'cat-cancel': if (layer && layer.kind === 'cat-form') openCategories(layer.catType); break;
    case 'pick-icon': {
      const form = el.closest('form');
      pickFormOption(el, 'pick-icon', form && form.id === 'acc-form' ? 'kind' : 'icon');
      break;
    }
    case 'pick-color': pickFormOption(el, 'pick-color', 'color'); break;
    case 'acc-add': openAccountForm('add'); break;
    case 'acc-add-child': openAccountForm('add-child', null, el.dataset.id); break;
    case 'acc-edit': openAccountForm('edit', el.dataset.id); break;
    case 'acc-delete': requestDeleteAccount(el.dataset.id); break;
    case 'acc-cancel': openAccounts(); break;
    case 'import-trigger': fileInputEl.value = ''; fileInputEl.click(); break;
    case 'import-json-merge': await applyJsonMerge(); break;
    case 'import-json-overwrite': requestOverwriteBackup(); break;
    case 'import-csv-apply': await applyCsvImport(); break;
    case 'share-json': await exportJson(true); break;
    case 'download-json': await exportJson(false); break;
    case 'share-csv': await exportCsv(true); break;
    case 'download-csv': await exportCsv(false); break;
    case 'open-background': openLayer({ kind: 'background' }); break;
    case 'pick-background': backgroundFileEl.value = ''; backgroundFileEl.click(); break;
    case 'remove-background': await requestRemoveBackground(); break;
    case 'theme-set': await setTheme(el.dataset.themeValue); break;
    case 'toggle-reminder': await toggleReminder(); break;
    case 'request-persist': await requestPersistentStorage(); break;
    case 'clear-transactions': requestClearTransactions(); break;
    case 'reset-all': requestResetAll(); break;
    case 'dialog-cancel': closeDialog(); break;
    case 'dialog-confirm': await confirmDialog(); break;
    case 'stats-mode': {
      const mode = el.dataset.mode;
      if (!['day', 'week', 'month', 'year', 'custom'].includes(mode)) return;
      state.statsMode = mode;
      state.statsAnchor = new Date();
      renderView({ preserveScroll: true });
      break;
    }
    case 'stats-prev': shiftStats(-1); break;
    case 'stats-next': shiftStats(1); break;
    case 'stats-current': state.statsAnchor = new Date(); renderView({ preserveScroll: true }); break;
    case 'stats-type': state.statsType = el.dataset.type === 'income' ? 'income' : 'expense'; renderView({ preserveScroll: true }); break;
    case 'stats-view': state.statsView = el.dataset.view === 'net' ? 'net' : 'flow'; renderView({ preserveScroll: true }); break;
    case 'stats-open-calendar': {
      openCalendarPicker({ value: formatDateISO(state.statsAnchor), markersMode: 'stats', onPick: (iso) => {
        if (!iso) return;
        const d = parseDateOnly(iso);
        if (!d) return;
        state.statsAnchor = d;
        state.statsMode = 'day';
        renderView({ preserveScroll: true });
      } });
      break;
    }
    case 'stats-custom-pick': {
      const field = el.dataset.field === 'end' ? 'end' : 'start';
      openCalendarPicker({ value: state.statsCustom[field], onPick: (iso) => {
        if (!iso) return;
        state.statsCustom[field] = iso;
        renderView({ preserveScroll: true });
      } });
      break;
    }
    case 'charts-period': {
      const period = el.dataset.period === 'year' ? 'year' : 'month';
      if (state.chartsPeriod === period) return;
      state.chartsPeriod = period;
      state.chartPick = { bars: null, line: null };
      state.chartResetScroll = true;
      renderView({ preserveScroll: true });
      break;
    }
    case 'charts-type': {
      const type = el.dataset.type === 'income' ? 'income' : 'expense';
      if (state.chartsType === type) return;
      state.chartsType = type;
      renderView({ preserveScroll: true });
      break;
    }
    case 'charts-view': {
      const view = el.dataset.view === 'net' ? 'net' : 'flow';
      if (state.chartsView === view) return;
      state.chartsView = view;
      state.chartPick = { bars: null, line: null };
      state.chartResetScroll = true;
      renderView({ preserveScroll: true });
      break;
    }
    case 'chart-zoom-in': zoomChartBy(CHART_ZOOM_STEP); break;
    case 'chart-zoom-out': zoomChartBy(1 / CHART_ZOOM_STEP); break;
    case 'chart-zoom-reset': setChartZoom(1); break;
    case 'reload-app': location.reload(); break;
    default: break;
  }
}

function handleInput(e) {
  const t = e.target;
  if (!t || !t.id) return;
  if (t.id === 'search-input') {
    state.filters.q = t.value;
    updateLedgerContent();
  } else if (t.id === 'tx-amount') {
    const err = document.getElementById('tx-error');
    if (err) err.hidden = true;
  }
}

async function handleChange(e) {
  const t = e.target;
  if (!t) return;
  if (t.id === 'filter-cat' && state.layer && state.layer.kind === 'filter') state.layer.draft.categoryId = t.value;
  else if (t.id === 'filter-account' && state.layer && state.layer.kind === 'filter') state.layer.draft.accountId = t.value;
  else if (t.id === 'currency-input') await handleCurrencyChange(t.value);
}

async function handleSubmit(e) {
  const form = e.target;
  if (!form || !form.id) return;
  if (form.id === 'tx-form') { e.preventDefault(); await handleTxSubmit(form); }
  else if (form.id === 'cat-form') { e.preventDefault(); await handleCategorySubmit(form); }
  else if (form.id === 'acc-form') { e.preventDefault(); await handleAccountSubmit(form); }
}

function handleKeydown(e) {
  if (e.key === 'Escape') {
    if (state.dialog) { e.preventDefault(); closeDialog(); }
    else if (state.picker) { e.preventDefault(); closePicker(); }
    else if (state.layer) { e.preventDefault(); closeLayer(); }
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches && e.target.matches('[data-chart]')) {
    e.preventDefault();
    pickChartBucket(e.target.dataset.chart, Number(e.target.dataset.index));
  }
}

function setupEvents() {
  document.addEventListener('click', (e) => { handleClick(e).catch((err) => { console.error(err); showToast('操作失败，请重试'); }); });
  document.addEventListener('input', handleInput);
  document.addEventListener('change', (e) => { handleChange(e).catch((err) => { console.error(err); showToast('操作失败，请重试'); }); });
  document.addEventListener('submit', (e) => { handleSubmit(e).catch((err) => { console.error(err); showToast('操作失败，请重试'); }); });
  document.addEventListener('keydown', handleKeydown);
  document.addEventListener('pointerdown', handleChartPointerDown, { passive: true });
  document.addEventListener('pointermove', handleChartPointerMove, { passive: false });
  document.addEventListener('pointerup', handleChartPointerEnd);
  document.addEventListener('pointercancel', handleChartPointerEnd);
  document.addEventListener('wheel', handleChartWheel, { passive: false, capture: true });
  fileInputEl.addEventListener('change', async () => {
    const file = fileInputEl.files && fileInputEl.files[0];
    fileInputEl.value = '';
    if (file) await handleImportFile(file);
  });
  backgroundFileEl.addEventListener('change', async () => {
    const file = backgroundFileEl.files && backgroundFileEl.files[0];
    backgroundFileEl.value = '';
    if (file) await handleBackgroundFile(file);
  });
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (state.settings.theme === 'system') applyTheme(); });
  window.addEventListener('resize', () => {
    if (state.view !== 'charts') return;
    clearTimeout(chartResizeTimer);
    chartResizeTimer = setTimeout(() => drawCharts(), 120);
  });
}

/* ---------- 启动 ---------- */

async function boot() {
  state.shareSupported = detectShareSupport();
  state.standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  try {
    await initDB();
    await reloadState();
    await loadBackground();
  } catch (err) {
    console.error(err);
    appEl.innerHTML = '<div class="boot-error">无法打开本地账本。<br>请确认浏览器未禁用本地存储，然后刷新重试。</div>';
    return;
  }
  applyTheme();
  setupEvents();
  await refreshStorageInfo(true);
  renderView();
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('action') === 'add') {
      history.replaceState(null, '', location.pathname + location.hash);
      openTxForm();
    }
  } catch (e) { /* 忽略 */ }
  registerServiceWorker();
}

boot();
