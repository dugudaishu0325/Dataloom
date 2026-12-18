// js/i18n.js - Interface localization runtime
//
// One semantic-key dictionary per supported language lives in js/locales/.
// UI modules never carry literal copy; they call t('<module>.<key>', params).
//
// Design notes:
// - Pure functions and locale state only. Persistence lives in
//   services/settings.js (IndexedDB) and is wired in by app.js/bootstrap, so
//   this module stays importable from Node tests and from db.js without a
//   circular dependency.
// - Dictionary values are either a string (with {name} placeholders) or a
//   function (params) => string. Functions handle English plurals without a
//   separate plural engine; Chinese entries can ignore the count.
// - Missing keys fall back to English, then to the key itself (and warn), so
//   a half-translated dictionary never renders "undefined".

import en from './locales/en.js';
import zhCN from './locales/zh-CN.js';
import zhTW from './locales/zh-TW.js';

export const DEFAULT_LOCALE = 'en';
export const SUPPORTED_LOCALES = ['en', 'zh-CN', 'zh-TW'];

/** Native display names, used by the language picker. Never translated. */
export const LOCALE_NAMES = {
  en: 'English',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
};

const DICTIONARIES = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
};

let currentLocale = DEFAULT_LOCALE;
const listeners = new Set();

/**
 * Map a BCP-47 tag (navigator.language or a stored value) onto one of the
 * supported locales. Traditional-script regions win over simplified ones.
 * @param {string} [tag]
 * @returns {'en'|'zh-CN'|'zh-TW'}
 */
export function normalizeLocale(tag) {
  const raw = String(tag || '').trim();
  if (!raw) return DEFAULT_LOCALE;
  const lower = raw.toLowerCase();
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-mo' || lower.includes('hant')) {
    return 'zh-TW';
  }
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh-CN';
  return DEFAULT_LOCALE;
}

/**
 * Guess the initial language from the browser environment.
 * @returns {'en'|'zh-CN'|'zh-TW'}
 */
export function detectLocale() {
  if (typeof navigator === 'undefined') return DEFAULT_LOCALE;
  const tags = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language];
  for (const tag of tags) {
    const normalized = normalizeLocale(tag);
    // normalizeLocale maps everything unknown to 'en'; only trust the first
    // tag that is actually a Chinese variant, otherwise fall through to the
    // browser's English default.
    if (normalized !== DEFAULT_LOCALE) return normalized;
  }
  return DEFAULT_LOCALE;
}

export function getLocale() {
  return currentLocale;
}

/**
 * Change the active interface language. Notifies subscribers and syncs the
 * document lang attribute. Persistence is the caller's job (settings.js).
 * @param {string} locale
 * @returns {boolean} true when the locale actually changed
 */
export function setLocale(locale) {
  const next = normalizeLocale(locale);
  if (next === currentLocale) return false;
  currentLocale = next;
  applyDocumentLocale();
  for (const fn of Array.from(listeners)) {
    try { fn(next); } catch (err) { console.error('[i18n] listener failed:', err); }
  }
  return true;
}

/**
 * Subscribe to locale changes. Returns an unsubscribe function.
 */
export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Keep <html lang> in sync with the active locale.
 */
export function applyDocumentLocale() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.setAttribute('lang', currentLocale);
}

function lookup(dict, key) {
  const parts = String(key).split('.');
  let node = dict;
  for (const part of parts) {
    if (node == null || typeof node !== 'object' || !(part in node)) return undefined;
    node = node[part];
  }
  return node;
}

function interpolate(template, params) {
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (
    params && params[name] != null ? String(params[name]) : match
  ));
}

/**
 * Translate a semantic key for the active locale.
 * @param {string} key    e.g. 'dataList.searchPlaceholder'
 * @param {object} [params] placeholders for {name} interpolation
 * @returns {string}
 */
export function t(key, params = {}) {
  const dict = DICTIONARIES[currentLocale] || DICTIONARIES.en;
  let entry = lookup(dict, key);
  let usedFallback = false;
  if (entry === undefined || entry === null || entry === '') {
    entry = lookup(DICTIONARIES.en, key);
    usedFallback = true;
  }
  if (entry === undefined || entry === null) {
    if (typeof console !== 'undefined') console.warn(`[i18n] missing key: ${key}`);
    return key;
  }
  const text = typeof entry === 'function' ? entry(params) : interpolate(entry, params);
  // An untranslated entry in a non-English dictionary falls back to English
  // silently; only warn when the key is entirely absent from English too.
  if (usedFallback && currentLocale !== DEFAULT_LOCALE && entry === key) {
    return key;
  }
  return text;
}

/**
 * Locale code for Intl / toLocaleString formatting.
 */
export function localeCode() {
  return currentLocale;
}

export default { t, getLocale, setLocale, onLocaleChange, detectLocale, normalizeLocale, applyDocumentLocale, localeCode, LOCALE_NAMES, SUPPORTED_LOCALES };
