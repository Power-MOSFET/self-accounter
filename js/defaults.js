export const APP_ID = 'jizhang';
export const APP_VERSION = '1.1.1';
export const SCHEMA_VERSION = 1;

// 低饱和配色，浅色与深色界面共用。
export const COLORS = [
  '#B5644E', '#5B7FA3', '#B0864B', '#768B5B', '#8E6E98',
  '#4F8D89', '#A86F7E', '#8C8678', '#4C7F6C', '#A97955',
];

export const CATEGORY_ICONS = [
  'food', 'coffee', 'transport', 'shopping', 'home', 'fun',
  'medical', 'study', 'gift', 'other', 'salary', 'bonus',
  'parttime', 'invest', 'redpacket', 'reimburse', 'phone', 'travel',
];

export const ACCOUNT_ICONS = ['cash', 'chat', 'wallet', 'card', 'phone', 'other'];

export const DEFAULT_SETTINGS = {
  currency: '¥',
  theme: 'system',
  backupReminder: true,
  backupReminderDays: 7,
  lastBackupAt: null,
};

export function createDefaultSettings() {
  return { ...DEFAULT_SETTINGS };
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const currency = typeof src.currency === 'string' && src.currency.trim() && src.currency.trim().length <= 3
    ? src.currency.trim() : DEFAULT_SETTINGS.currency;
  const theme = ['system', 'light', 'dark'].includes(src.theme) ? src.theme : 'system';
  const backupReminder = typeof src.backupReminder === 'boolean' ? src.backupReminder : true;
  const days = Number.isInteger(src.backupReminderDays) && src.backupReminderDays > 0 && src.backupReminderDays <= 365
    ? src.backupReminderDays : DEFAULT_SETTINGS.backupReminderDays;
  const lastBackupAt = Number.isFinite(src.lastBackupAt) && src.lastBackupAt > 0 ? src.lastBackupAt : null;
  return { currency, theme, backupReminder, backupReminderDays: days, lastBackupAt };
}

const EXPENSE_DEFS = [
  ['food', '餐饮', 'food', 0],
  ['transport', '交通', 'transport', 1],
  ['shopping', '购物', 'shopping', 2],
  ['home', '居住', 'home', 3],
  ['fun', '娱乐', 'fun', 4],
  ['medical', '医疗', 'medical', 5],
  ['study', '学习', 'study', 9],
  ['gift', '人情', 'gift', 6],
  ['other', '其他', 'other', 7],
];

const INCOME_DEFS = [
  ['salary', '工资', 'salary', 8],
  ['bonus', '奖金', 'bonus', 2],
  ['parttime', '兼职', 'parttime', 1],
  ['invest', '理财', 'invest', 5],
  ['redpacket', '红包', 'redpacket', 0],
  ['reimburse', '报销', 'reimburse', 4],
  ['other', '其他', 'other', 7],
];

export function createDefaultCategories() {
  const make = (defs, type) => defs.map(([key, name, icon, colorIndex], order) => ({
    id: `cat_${type}_${key}`, name, type, icon, color: COLORS[colorIndex], order, archived: false,
  }));
  return [...make(EXPENSE_DEFS, 'expense'), ...make(INCOME_DEFS, 'income')];
}

export function createDefaultAccounts() {
  return [
    { id: 'acc_cash', name: '现金', kind: 'cash', order: 0, parentId: null },
    { id: 'acc_wechat', name: '微信', kind: 'chat', order: 1, parentId: null },
    { id: 'acc_alipay', name: '支付宝', kind: 'wallet', order: 2, parentId: null },
    { id: 'acc_bank', name: '银行卡', kind: 'card', order: 3, parentId: null },
  ];
}
