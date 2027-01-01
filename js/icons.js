// 全部图标为内联线性 SVG，不依赖字体或外部资源。
const PATHS = {
  ledger: '<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  charts: '<circle cx="12" cy="12" r="8.5"/><path d="M12 12V3.5M12 12l6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  stats: '<path d="M5 20v-6M10 20V4.5M15 20v-9M20 20V7.5"/>',
  settings: '<path d="M4 7h8.5M17.5 7H20M4 17h2.5M11.5 17H20"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  'chevron-left': '<path d="m14.5 6-6 6 6 6"/>',
  'chevron-right': '<path d="m9.5 6 6 6-6 6"/>',
  'chevron-down': '<path d="m6 9.5 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  filter: '<path d="M4 6h16l-6.2 7.2V19l-3.6 1.8v-7.6L4 6Z"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  shield: '<path d="M12 3.5 5 6v5.5c0 4.1 2.8 7.1 7 9 4.2-1.9 7-4.9 7-9V6l-7-2.5Z"/><path d="m9 12 2.1 2.1 4-4.2"/>',
  share: '<circle cx="18" cy="5.5" r="2.2"/><circle cx="6" cy="12" r="2.2"/><circle cx="18" cy="18.5" r="2.2"/><path d="m8 10.9 7.9-4.3M8 13.1l7.9 4.3"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/>',
  upload: '<path d="M12 16V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M5 19.5h14"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a1.5 1.5 0 0 1-2.1 0L3.5 12.8V3.5h9.3l7.8 7.8a1.5 1.5 0 0 1 0 2.1Z"/><circle cx="8" cy="8" r="1.3"/>',
  bell: '<path d="M18 9.5a6 6 0 0 0-12 0c0 5.5-2.3 6.2-2.3 6.2h16.6S18 15 18 9.5Z"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="m8.8 7.8 3.2 4.2 3.2-4.2M12 12v4.7M8.8 12.5h6.4M8.8 15h6.4"/>',
  database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/><path d="M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 12.5h9L17.5 7"/><path d="M10 11v5M14 11v5"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><rect x="4" y="8" width="16.5" height="11.5" rx="2.5"/><path d="M16.3 11.8h1.5a1.5 1.5 0 0 1 0 3h-1.5"/><circle cx="16.4" cy="13.3" r=".45" fill="currentColor" stroke="none"/>',
  receipt: '<path d="M6 3.5h12v17l-2.4-1.6L13.2 20.5 12 19.5l-1.2 1-2.4-1.6L6 20.5v-17Z"/><path d="M9 8h6M9 12h6M9 15.5h3.5"/>',

  food: '<path d="M4 3.5v5.5a2.5 2.5 0 0 0 5 0V3.5"/><path d="M6.5 3.5v17"/><path d="M19.5 20.5V3.5c-2.3 1.8-3.5 4.4-3.5 7.5h3.5"/>',
  coffee: '<path d="M4.5 9h12v5.5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9Z"/><path d="M16.5 10.5h1.8a2.6 2.6 0 0 1 0 5.2h-1.8"/><path d="M8 3.5V6M12 3.5V6"/>',
  transport: '<rect x="5" y="3.5" width="14" height="16" rx="2.5"/><path d="M5 11h14M8 19.5v1.5M16 19.5v1.5M8 7h8"/><circle cx="8.6" cy="15" r="1" fill="currentColor" stroke="none"/><circle cx="15.4" cy="15" r="1" fill="currentColor" stroke="none"/>',
  shopping: '<path d="M5.5 8h13l1 12.5h-15L5.5 8Z"/><path d="M9 8V6.2a3 3 0 0 1 6 0V8"/>',
  home: '<path d="m3 11 9-7.5L21 11"/><path d="M5.5 9.8V20h13V9.8"/><path d="M10 20v-5.5h4V20"/>',
  fun: '<path d="M7.2 8h9.6a4 4 0 0 1 3.9 3.1l.8 4a2.4 2.4 0 0 1-4.3 1.7L15.5 15h-7l-1.7 1.8a2.4 2.4 0 0 1-4.3-1.7l.8-4A4 4 0 0 1 7.2 8Z"/><path d="M8 11v3M6.5 12.5h3"/><circle cx="15.5" cy="11.7" r=".8" fill="currentColor" stroke="none"/><circle cx="17.4" cy="13.6" r=".8" fill="currentColor" stroke="none"/>',
  medical: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7 7-7Z"/><path d="M3.2 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.3"/>',
  study: '<path d="M12 6.5C10.3 5 7.8 4.5 4 5v13.5c3.8-.5 6.3 0 8 1.5 1.7-1.5 4.2-2 8-1.5V5c-3.8-.5-6.3 0-8 1.5Z"/><path d="M12 6.5V20"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1.2"/><path d="M5 12v8h14v-8M12 8v12"/><path d="M12 8c-1.8-3.8-5.8-4.2-5.8-1.8S9 8 12 8Zm0 0c1.8-3.8 5.8-4.2 5.8-1.8S15 8 12 8Z"/>',
  other: '<circle cx="12" cy="12" r="8.5"/><circle cx="8.2" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="15.8" cy="12" r="1" fill="currentColor" stroke="none"/>',
  salary: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7"/><path d="M3 12.5h18M12 11.5v2.5"/>',
  bonus: '<circle cx="12" cy="9" r="5.5"/><path d="m8.6 13.6-1.6 7.4 5-2.9 5 2.9-1.6-7.4"/><path d="m10 9 1.4 1.5 2.6-2.8"/>',
  parttime: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.3l3.3 2"/>',
  invest: '<path d="m3.5 17 5.5-5.5 4 4 7.5-8"/><path d="M15 7.5h5.5V13"/>',
  redpacket: '<rect x="6" y="3.5" width="12" height="17" rx="2.2"/><path d="M6 9.5c3.8 2.2 8.2 2.2 12 0"/><circle cx="12" cy="11" r="1.5" fill="currentColor" stroke="none"/>',
  reimburse: '<path d="M6 3.5h12v17l-2.4-1.6L13.2 20.5 12 19.5l-1.2 1-2.4-1.6L6 20.5v-17Z"/><path d="M9 8h6M9 12h6M9 15.5h3.5"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M10.5 18.3h3"/>',
  travel: '<rect x="4.5" y="7.5" width="15" height="12.5" rx="2.5"/><path d="M9 7.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v2.5M9.5 11v5.5M14.5 11v5.5"/>',

  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><circle cx="6.3" cy="12" r=".7" fill="currentColor" stroke="none"/><circle cx="17.7" cy="12" r=".7" fill="currentColor" stroke="none"/>',
  chat: '<path d="M20.5 11.5a8.3 8.3 0 0 1-8.3 8.3H7.5L3.5 22v-5.2a8.3 8.3 0 1 1 17-5.3Z"/><circle cx="9" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="13" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="17" cy="11.5" r=".9" fill="currentColor" stroke="none"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19"/><path d="M6.5 15h4"/>',
  theme: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.6" cy="9.5" r="1.4"/><path d="m4 17 4.8-4.8 3.2 3.2 2.4-2.4L20 18.6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/><path d="M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.3l3.3 2"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
};

export const ICON_LABELS = {
  food: '餐饮', coffee: '咖啡饮品', transport: '交通', shopping: '购物', home: '居住', fun: '娱乐',
  medical: '医疗', study: '学习', gift: '人情', other: '通用', salary: '工资', bonus: '奖金',
  parttime: '兼职', invest: '理财', redpacket: '红包', reimburse: '报销', phone: '手机通讯', travel: '旅行',
  cash: '现金', chat: '聊天/社交', wallet: '电子钱包', card: '银行卡', ledger: '账本', charts: '图表',
  plus: '加号', stats: '统计', settings: '设置', tag: '分类', bell: '提醒', coin: '货币', database: '数据库',
  shield: '安全', theme: '外观', image: '图片', trash: '删除', share: '分享', download: '下载', upload: '导入', search: '搜索',
  filter: '筛选', x: '关闭', receipt: '票据', calendar: '日历', clock: '时间', minus: '缩小', check: '已选中',
};

export function icon(name, size = 24, className = '') {
  const body = PATHS[name] || PATHS.other;
  return `<svg class="icon${className ? ' ' + className : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}
