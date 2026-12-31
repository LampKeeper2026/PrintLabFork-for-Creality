import english from './ui.en-GB.json' with {type: 'json'};
import japanese from './ui.ja-JP.json' with {type: 'json'};

import {useSyncExternalStore} from 'react';

const japaneseLanguage = 'ja-JP';
const chineseLanguage = 'zh-CN';
const englishLanguage = 'en-GB';
const supportedLanguages = [japaneseLanguage, englishLanguage, chineseLanguage];
const storageKey = 'printlab-language';

function supported(language) {
  return supportedLanguages.includes(language) ? language : japaneseLanguage;
}

function valid(value) {
  return supportedLanguages.includes(value);
}

function browserLanguage() {
  const nav = globalThis.navigator?.language || '';
  if (/^ja\b/i.test(nav)) return japaneseLanguage;
  if (/^zh\b/i.test(nav)) return chineseLanguage;
  if (/^en\b/i.test(nav)) return englishLanguage;
  return japaneseLanguage;
}

let manual;
try { manual = globalThis.localStorage?.getItem(storageKey); } catch {}
let language = valid(manual) ? manual : browserLanguage();

export function applyWorkspaceDefaultLanguage(next) {
  if (valid(manual)) return language;
  const resolved = valid(next) ? next : browserLanguage();
  return resolved === language ? language : activate(resolved);
}

export function getLanguage() {
  return language;
}

export function setLanguage(next) {
  manual = supported(next);
  try { globalThis.localStorage?.setItem(storageKey, manual); } catch {}
  return activate(manual);
}

function activate(next) {
  language = next;
  syncDocument();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('printlab:language'));
  return language;
}

function syncDocument() {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
    document.title = t('PrintLab · 设计工作室');
  }
}
syncDocument();

function subscribe(listener) {
  window.addEventListener('printlab:language', listener);
  return () => window.removeEventListener('printlab:language', listener);
}

export function useLanguage() {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

export function t(message, ...values) {
  let translated = message;
  if (language === japaneseLanguage && Object.hasOwn(japanese, message)) {
    translated = japanese[message];
  } else if (language === englishLanguage && Object.hasOwn(english, message)) {
    translated = english[message];
  }
  return values.length
    ? translated.replace(/\{(\d+)\}/g, (token, index) => index < values.length ? String(values[index]) : token)
    : translated;
}

export function nozzleRoute(route) {
  if (!route?.text) return t('喷嘴路线待核实');
  const prefix = `${route.ams_label || route.text.split(" → ")[0]} → `;
  if (!route.text.startsWith(prefix)) return route.text;
  return prefix + t(route.text.slice(prefix.length));
}

const tagsEn = {
  "拍摄器材": "Photography",
  "桌面数码": "Desk Tech",
  "家居壁挂": "Home Mount",
  "宠物": "Pets",
  "工作室": "Studio",
  "磁吸": "Magnetic",
  "壁挂": "Wall Mount",
  "多色": "Multicolor",
  "免支撑": "Support-Free",
  "含五金": "Hardware",
  "已验证好打": "Print Verified",
  "常重打": "Frequent Print",
  "高迭代": "High Iteration",
  "收纳": "Storage",
  "支架": "Stand",
  "家居": "Home",
  "摆件": "Decor",
  "机器人": "Robotics",
  "配件": "Accessory",
  "有配件清单": "Has Parts List",
  "改装": "Mod",
  "转接件": "Adapter",
  "保护壳": "Case",
  "防护": "Protection",
  "托盘": "Tray",
  "夹持": "Clamp",
  "标志": "Badge",
  "卡册": "Card Album",
  "空间复原": "Room Model",
  "握把": "Grip",
  "外部成品": "External Print",
  "充电": "Charging",
  "家具": "Home"
};

const tagsJa = {
  "拍摄器材": "撮影機材",
  "桌面数码": "デスク周り",
  "家居壁挂": "壁掛け・収納",
  "宠物": "ペット",
  "工作室": "スタジオ",
  "磁吸": "マグネット",
  "壁挂": "壁掛け",
  "多色": "多色印刷",
  "免支撑": "サポート不要",
  "含五金": "市販金具あり",
  "已验证好打": "印刷検証済",
  "常重打": "リピート印刷",
  "高迭代": "高反復設計",
  "收纳": "収納",
  "支架": "スタンド",
  "家居": "ホーム",
  "摆件": "インテリア",
  "机器人": "ロボティクス",
  "配件": "アクセサリ",
  "有配件清单": "パーツ一覧あり",
  "改装": "改造・リミックス",
  "转接件": "アダプタ",
  "保护壳": "ケース",
  "防护": "保護カバー",
  "托盘": "トレイ",
  "夹持": "クランプ",
  "标志": "ロゴ・プレート",
  "卡册": "カード収納",
  "空间复原": "空間モデル",
  "握把": "グリップ",
  "外部成品": "外部モデル",
  "充电": "充電アクセサリ",
  "家具": "家具"
};

export function translateTagLabel(name) {
  if (language === japaneseLanguage && Object.hasOwn(tagsJa, name)) return tagsJa[name];
  if (language === englishLanguage && Object.hasOwn(tagsEn, name)) return tagsEn[name];
  return name;
}

export function formatDate(value, options) {
  return new Date(value).toLocaleString(language, options);
}

export function formatMonth(value) {
  return formatDate(value, {month: 'long', year: 'numeric'});
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const minutes = Math.ceil(seconds / 60), hours = Math.floor(minutes / 60);
  if (language === englishLanguage) return [hours && hours + 'h', (!hours || minutes % 60) && minutes % 60 + 'm'].filter(Boolean).join(' ');
  if (language === japaneseLanguage) return hours ? `${hours}時間${minutes % 60 ? `${minutes % 60}分` : ''}` : `${minutes}分`;
  return hours ? `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}` : `${minutes} 分钟`;
}
