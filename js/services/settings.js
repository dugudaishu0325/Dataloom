// js/services/settings.js - Persisted user preferences
//
// Thin, typed accessors over the single app_settings record in IndexedDB
// (see db.js). Keeping persistence here instead of inside i18n.js means the
// translation runtime stays dependency-free and usable from Node tests and
// from db.js itself.

import { getAppSettings, updateAppSettings } from './db.js';
import { detectLocale, getLocale, setLocale, normalizeLocale } from '../i18n.js';

/**
 * Read the saved interface language, or null when the user never chose one.
 * @returns {Promise<'en'|'zh-CN'|'zh-TW'|null>}
 */
export async function getLanguagePreference() {
  try {
    const settings = await getAppSettings();
    return settings && settings.language ? normalizeLocale(settings.language) : null;
  } catch (err) {
    console.warn('[settings] failed to read language preference:', err);
    return null;
  }
}

/**
 * Persist the interface language for future sessions.
 */
export async function saveLanguagePreference(locale) {
  await updateAppSettings({ language: normalizeLocale(locale) });
}

/**
 * Bootstrap helper: apply the saved language, or the browser guess on first
 * run. Called once from app.js before the first render.
 */
export async function initLanguage() {
  const saved = await getLanguagePreference();
  const locale = saved || detectLocale();
  setLocale(locale);
  return getLocale();
}

/**
 * User-facing switch: apply immediately, then persist. Persistence failure
 * must not roll back the already-applied UI language for this session.
 */
export async function changeLanguage(locale) {
  const changed = setLocale(locale);
  if (!changed) return false;
  try {
    await saveLanguagePreference(locale);
  } catch (err) {
    console.warn('[settings] failed to save language preference:', err);
  }
  return true;
}
