import {
  APP_ID, APP_VERSION, SCHEMA_VERSION, normalizeSettings,
} from './defaults.js';
import {
  formatDateISO, formatTimeHM, formatTimeHMS, centsToInput, parseAmount, combineDateTime, escapeHTML,
} from './utils.js';

/* ==================== JSON 完整备份 ==================== */

export function buildBackup({ transactions, categories, accounts, settings }, now = new Date()) {
  return {
    app: APP_ID,
    schema: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    exportedAt: now.toISOString(),
    data: {
      transactions: transactions.map((t) => ({
        id: t.id, type: t.type, amount: t.amount, categoryId: t.categoryId, accountId: t.accountId,
        time: t.time, note: t.note || '', createdAt: t.createdAt, updatedAt: t.updatedAt,
      })),
      categories: categories.map((c) => ({
        id: c.id, name: c.name, type: c.type, icon: c.icon, color: c.color,
        order: c.order, archived: !!c.archived,
      })),
      accounts: accounts.map((a) => ({ id: a.id, name: a.name, kind: a.kind, order: a.order, parentId: a.parentId || null })),
      settings: normalizeSettings(settings),
    },
  };
}

const MAX_AMOUNT = 99999999999;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (error) => ({ ok: false, error });

/** 校验并归一化备份对象，避免损坏或手工修改的文件写入数据库。 */
export function validateBackup(raw) {
  if (!isObject(raw)) return fail('备份文件内容为空或格式不正确');
  if (raw.app !== APP_ID) return fail('这不是记账应用导出的备份文件');
  if (raw.schema !== SCHEMA_VERSION) {
    return fail(typeof raw.schema === 'number' && raw.schema > SCHEMA_VERSION
      ? '备份版本高于当前应用，请先更新应用' : '不支持的备份版本');
  }
  if (!isObject(raw.data)) return fail('备份文件缺少数据');
  const { data } = raw;
  if (!Array.isArray(data.categories) || !Array.isArray(data.accounts) || !Array.isArray(data.transactions)) {
    return fail('备份文件的数据结构不完整');
  }

  const categories = [];
  const catIds = new Set();
  for (const item of data.categories) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id.trim()) return fail('备份中存在无效的分类');
    if (catIds.has(item.id)) return fail('备份中存在重复的分类编号');
    if (typeof item.name !== 'string' || !item.name.trim()) return fail('备份中存在没有名称的分类');
    if (item.type !== 'expense' && item.type !== 'income') return fail('备份中存在类型无效的分类');
    catIds.add(item.id);
    categories.push({
      id: item.id,
      name: item.name.trim().slice(0, 30),
      type: item.type,
      icon: typeof item.icon === 'string' && item.icon ? item.icon : 'other',
      color: typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : '#8C8678',
      order: Number.isFinite(item.order) ? item.order : categories.length,
      archived: item.archived === true,
    });
  }
  if (!categories.length) return fail('备份中没有任何分类');
  if (!categories.some((c) => c.type === 'expense' && !c.archived) || !categories.some((c) => c.type === 'income' && !c.archived)) {
    return fail('备份中缺少可用的收支分类');
  }
  const catMap = new Map(categories.map((c) => [c.id, c]));

  const accounts = [];
  const accIds = new Set();
  for (const item of data.accounts) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id.trim()) return fail('备份中存在无效的账户');
    if (accIds.has(item.id)) return fail('备份中存在重复的账户编号');
    if (typeof item.name !== 'string' || !item.name.trim()) return fail('备份中存在没有名称的账户');
    accIds.add(item.id);
    accounts.push({
      id: item.id,
      name: item.name.trim().slice(0, 30),
      kind: typeof item.kind === 'string' && item.kind ? item.kind : 'other',
      order: Number.isFinite(item.order) ? item.order : accounts.length,
      parentId: typeof item.parentId === 'string' && item.parentId.trim() ? item.parentId.trim() : null,
    });
  }
  if (!accounts.length) return fail('备份中没有任何账户');
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  for (const a of accounts) {
    if (!a.parentId) continue;
    if (a.parentId === a.id) return fail('备份中存在无效的子账户关系');
    const parent = accMap.get(a.parentId);
    if (!parent) return fail('备份中的子账户引用了不存在的父账户');
    if (parent.parentId) return fail('备份中的子账户只支持一级');
  }

  const transactions = [];
  const txIds = new Set();
  for (const item of data.transactions) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id.trim()) return fail('备份中存在无效的记录');
    if (txIds.has(item.id)) return fail('备份中存在重复的记录编号');
    if (item.type !== 'expense' && item.type !== 'income') return fail('备份中存在类型无效的记录');
    if (!Number.isInteger(item.amount) || item.amount <= 0 || item.amount > MAX_AMOUNT) return fail('备份中存在金额无效的记录');
    if (typeof item.categoryId !== 'string' || typeof item.accountId !== 'string') return fail('备份中的记录缺少分类或账户');
    const cat = catMap.get(item.categoryId);
    const acc = accMap.get(item.accountId);
    if (!cat || !acc) return fail('备份中的记录引用了不存在的分类或账户');
    if (cat.type !== item.type) return fail('备份中的记录与分类类型不一致');
    if (!Number.isFinite(item.time)) return fail('备份中存在时间无效的记录');
    txIds.add(item.id);
    const created = Number.isFinite(item.createdAt) ? item.createdAt : item.time;
    transactions.push({
      id: item.id,
      type: item.type,
      amount: item.amount,
      categoryId: item.categoryId,
      accountId: item.accountId,
      time: item.time,
      note: typeof item.note === 'string' ? item.note : '',
      createdAt: created,
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : created,
    });
  }

  const exportedAt = typeof raw.exportedAt === 'string' && !Number.isNaN(Date.parse(raw.exportedAt))
    ? new Date(raw.exportedAt).toISOString() : null;

  return {
    ok: true,
    backup: {
      app: APP_ID,
      schema: SCHEMA_VERSION,
      appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
      exportedAt,
      data: { transactions, categories, accounts, settings: normalizeSettings(data.settings) },
    },
  };
}

/* ==================== CSV ==================== */

export const CSV_HEADERS = ['日期', '时间', '类型', '金额', '分类', '账户', '备注', '记录时间'];
export const REQUIRED_CSV_HEADERS = ['日期', '时间', '类型', '金额', '分类', '账户', '备注'];

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** 导出全部记录，UTF-8 BOM + CRLF，方便 Excel / WPS 直接打开。 */
export function buildCSV(transactions, categories, accounts) {
  const cats = new Map(categories.map((c) => [c.id, c]));
  const accs = new Map(accounts.map((a) => [a.id, a]));
  const sorted = [...transactions].sort((a, b) => a.time - b.time || a.createdAt - b.createdAt);
  const lines = [CSV_HEADERS.join(',')];
  for (const tx of sorted) {
    const d = new Date(tx.time);
    const cat = cats.get(tx.categoryId);
    const acc = accs.get(tx.accountId);
    lines.push([
      formatDateISO(d),
      formatTimeHMS(d),
      tx.type === 'income' ? '收入' : '支出',
      centsToInput(tx.amount),
      cat ? cat.name : '',
      acc ? acc.name : '',
      tx.note || '',
      formatDateISO(new Date(Number.isFinite(tx.createdAt) ? tx.createdAt : tx.time)) + ' ' + formatTimeHM(new Date(Number.isFinite(tx.createdAt) ? tx.createdAt : tx.time)),
    ].map(csvEscape).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function parseCSVRecords(text) {
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let physicalLine = 1;
  let recordLine = 1;

  const endRecord = () => {
    row.push(field);
    records.push({ fields: row, line: recordLine });
    row = [];
    field = '';
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        if (ch === '\n') physicalLine++;
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      endRecord();
      physicalLine++;
      recordLine = physicalLine;
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('CSV 中存在未闭合的引号');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push({ fields: row, line: recordLine });
  }
  return records.filter((r) => r.fields.some((v) => String(v).trim() !== ''));
}

/** 解析 CSV 为二维数组（用于测试与通用解析）。 */
export function parseCSV(text) {
  return parseCSVRecords(text).map((r) => r.fields);
}

/**
 * 分析 CSV 导入：校验行、映射分类与账户名称、检测完全重复的记录。
 * 纯函数，不读写数据库；结构性问题直接抛出 Error。
 */
export function analyzeCSVImport(text, { transactions = [], categories = [], accounts = [] } = {}) {
  const records = parseCSVRecords(text);
  if (!records.length) throw new Error('CSV 文件是空的');
  const header = records[0].fields.map((h) => h.trim());
  const missing = REQUIRED_CSV_HEADERS.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`CSV 表头缺少：${missing.join('、')}。请使用本应用导出的 CSV 作为模板。`);
  const col = Object.fromEntries(CSV_HEADERS.map((h) => [h, header.indexOf(h)]));
  const dataRecords = records.slice(1);
  if (!dataRecords.length) throw new Error('CSV 中没有记录');

  const catByName = new Map();
  for (const c of categories) catByName.set(c.type + '\u0000' + String(c.name).trim(), c);
  const accByName = new Map();
  for (const a of accounts) accByName.set(String(a.name).trim(), a);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const accById = new Map(accounts.map((a) => [a.id, a]));

  const sig = (type, amount, catName, accName, time, note) => JSON.stringify([type, amount, catName, accName, time, note]);
  const seen = new Set();
  for (const tx of transactions) {
    const c = catById.get(tx.categoryId);
    const a = accById.get(tx.accountId);
    seen.add(sig(tx.type, tx.amount, c ? String(c.name).trim() : '', a ? String(a.name).trim() : '', Math.floor(tx.time / 1000) * 1000, String(tx.note || '').trim()));
  }

  const rows = [];
  const errors = [];
  const duplicates = [];
  const pendingCats = new Map();
  const pendingAccs = new Map();

  for (const rec of dataRecords) {
    const { fields, line } = rec;
    const get = (name) => String(fields[col[name]] ?? '').trim();
    const issues = [];
    if (fields.length > header.length && fields.slice(header.length).some((v) => String(v).trim() !== '')) {
      issues.push('列数多于表头');
    }

    const rawType = get('类型');
    const type = rawType === '支出' || rawType === 'expense' ? 'expense'
      : rawType === '收入' || rawType === 'income' ? 'income' : null;
    if (!type) issues.push('类型应为“支出”或“收入”');

    const amount = parseAmount(get('金额'), { grouping: true });
    if (amount === null) issues.push('金额应为大于 0 的数字，最多两位小数');

    const dateStr = get('日期');
    let timeStr = get('时间');
    if (!timeStr) timeStr = '00:00';
    const dt = combineDateTime(dateStr, timeStr);
    if (!dt) {
      const dateOk = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(dateStr) && combineDateTime(dateStr, '00:00') !== null;
      if (!dateOk) issues.push('日期格式应为 YYYY-MM-DD，且日期有效');
      else issues.push('时间格式应为 HH:mm 或 HH:mm:ss');
    }

    const catName = get('分类');
    const accName = get('账户');
    if (!catName) issues.push('分类不能为空');
    if (!accName) issues.push('账户不能为空');
    const note = get('备注');

    let recordedAt = null;
    const recordedRaw = get('记录时间');
    if (recordedRaw) {
      const parts = recordedRaw.split(/[ T]/);
      const rd = parts.length >= 2 ? combineDateTime(parts[0], parts[1]) : null;
      if (!rd) issues.push('记录时间格式应为 YYYY-MM-DD HH:mm');
      else recordedAt = rd.getTime();
    }

    if (issues.length) {
      errors.push({ line, message: issues.join('；') });
      continue;
    }

    const time = dt.getTime();
    const key = sig(type, amount, catName, accName, time, note);
    if (seen.has(key)) {
      duplicates.push({ line });
      continue;
    }
    seen.add(key);
    rows.push({ type, amount, categoryName: catName, accountName: accName, time, note, recordedAt });
    if (!catByName.has(type + '\u0000' + catName) && !pendingCats.has(type + '\u0000' + catName)) {
      pendingCats.set(type + '\u0000' + catName, { name: catName, type });
    }
    if (!accByName.has(accName) && !pendingAccs.has(accName)) {
      pendingAccs.set(accName, { name: accName });
    }
  }

  return {
    rows,
    errors,
    duplicates,
    newCategories: [...pendingCats.values()],
    newAccounts: [...pendingAccs.values()],
    totalRows: dataRecords.length,
  };
}

/** 仅用于错误提示中避免 XSS 的辅助导出（界面共用）。 */
export const escapeForMessage = escapeHTML;
