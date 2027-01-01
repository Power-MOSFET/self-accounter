import {
  createDefaultAccounts, createDefaultCategories, createDefaultSettings, normalizeSettings,
} from './defaults.js';

const DB_NAME = 'jizhang';
const DB_VERSION = 2;
let dbPromise = null;

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('本地数据库请求失败'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('本地数据库写入失败'));
    tx.onabort = () => reject(tx.error || new Error('本地数据库写入被中止'));
  });
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('当前浏览器不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('transactions')) {
        const store = db.createObjectStore('transactions', { keyPath: 'id' });
        store.createIndex('time', 'time', { unique: false });
      }
      if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('accounts')) db.createObjectStore('accounts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
    req.onblocked = () => reject(new Error('数据库被其他页面占用'));
  });
  return dbPromise;
}

export async function initDB() {
  const db = await openDB();
  const current = await request(db.transaction('meta', 'readonly').objectStore('meta').get('settings'));
  if (current && current.value) return;
  const tx = db.transaction(['categories', 'accounts', 'meta'], 'readwrite');
  const cats = tx.objectStore('categories');
  const accs = tx.objectStore('accounts');
  for (const c of createDefaultCategories()) cats.put(c);
  for (const a of createDefaultAccounts()) accs.put(a);
  tx.objectStore('meta').put({ key: 'settings', value: createDefaultSettings() });
  await txDone(tx);
}

export async function loadAllData() {
  const db = await openDB();
  const [transactions, categories, accounts, settingsRec] = await Promise.all([
    request(db.transaction('transactions', 'readonly').objectStore('transactions').getAll()),
    request(db.transaction('categories', 'readonly').objectStore('categories').getAll()),
    request(db.transaction('accounts', 'readonly').objectStore('accounts').getAll()),
    request(db.transaction('meta', 'readonly').objectStore('meta').get('settings')),
  ]);
  return {
    transactions: transactions || [],
    categories: categories || [],
    accounts: accounts || [],
    settings: normalizeSettings(settingsRec ? settingsRec.value : null),
  };
}

export async function clearAllTransactions() {
  const db = await openDB();
  const trans = db.transaction('transactions', 'readwrite');
  trans.objectStore('transactions').clear();
  await txDone(trans);
}

/** 彻底删除并重建账本数据库（恢复初始状态使用）。 */
export async function resetDatabase() {
  let db = null;
  try { db = await openDB(); } catch (e) { /* 尚未打开则直接删除 */ }
  if (db) { try { db.close(); } catch (e) { /* 忽略 */ } }
  dbPromise = null;
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('删除本地数据库失败'));
    req.onblocked = () => reject(new Error('数据库仍被占用，请关闭其他记账窗口后重试'));
  });
  await initDB();
}

export async function putTransaction(tx) {
  const db = await openDB();
  const trans = db.transaction('transactions', 'readwrite');
  trans.objectStore('transactions').put(tx);
  await txDone(trans);
}

export async function deleteTransaction(id) {
  const db = await openDB();
  const trans = db.transaction('transactions', 'readwrite');
  trans.objectStore('transactions').delete(id);
  await txDone(trans);
}

export async function putCategory(category) {
  const db = await openDB();
  const trans = db.transaction('categories', 'readwrite');
  trans.objectStore('categories').put(category);
  await txDone(trans);
}

export async function deleteCategory(id) {
  const db = await openDB();
  const trans = db.transaction('categories', 'readwrite');
  trans.objectStore('categories').delete(id);
  await txDone(trans);
}

export async function putAccount(account) {
  const db = await openDB();
  const trans = db.transaction('accounts', 'readwrite');
  trans.objectStore('accounts').put(account);
  await txDone(trans);
}

export async function deleteAccount(id) {
  const db = await openDB();
  const trans = db.transaction('accounts', 'readwrite');
  trans.objectStore('accounts').delete(id);
  await txDone(trans);
}

export async function saveSettings(settings) {
  const db = await openDB();
  const trans = db.transaction('meta', 'readwrite');
  trans.objectStore('meta').put({ key: 'settings', value: normalizeSettings(settings) });
  await txDone(trans);
}

/** 覆盖全部数据（导入恢复、清空重置共用）。 */
export async function replaceAllData({ transactions, categories, accounts, settings }) {
  const db = await openDB();
  const names = ['transactions', 'categories', 'accounts', 'meta'];
  const trans = db.transaction(names, 'readwrite');
  for (const name of names) trans.objectStore(name).clear();
  const txs = trans.objectStore('transactions');
  const cats = trans.objectStore('categories');
  const accs = trans.objectStore('accounts');
  for (const item of transactions) txs.put(item);
  for (const item of categories) cats.put(item);
  for (const item of accounts) accs.put(item);
  trans.objectStore('meta').put({ key: 'settings', value: normalizeSettings(settings) });
  await txDone(trans);
}

/* ---------- 本机资源（背景图片等，不随 JSON 备份导出） ---------- */

export async function getAsset(key) {
  const db = await openDB();
  return request(db.transaction('assets', 'readonly').objectStore('assets').get(key));
}

export async function putAsset(asset) {
  const db = await openDB();
  const trans = db.transaction('assets', 'readwrite');
  trans.objectStore('assets').put(asset);
  await txDone(trans);
}

export async function deleteAsset(key) {
  const db = await openDB();
  const trans = db.transaction('assets', 'readwrite');
  trans.objectStore('assets').delete(key);
  await txDone(trans);
}

/** 单事务批量写入若干新增项。 */
export async function putMany({ transactions = [], categories = [], accounts = [] }) {
  const db = await openDB();
  const trans = db.transaction(['transactions', 'categories', 'accounts'], 'readwrite');
  const txs = trans.objectStore('transactions');
  const cats = trans.objectStore('categories');
  const accs = trans.objectStore('accounts');
  for (const item of transactions) txs.put(item);
  for (const item of categories) cats.put(item);
  for (const item of accounts) accs.put(item);
  await txDone(trans);
}
