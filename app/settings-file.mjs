// 本机设置文件（app/settings.local.json，测试用 RECIPE_SETTINGS 换成临时文件）怎么读、怎么安全地改。
// 不依赖 paths.mjs（那里一导入就去找数据文件夹），datadir.mjs、tools/draw.mjs 也能用。
//
// 为什么单独一个模块：以前到处是「readSettings() → 改一项 → writeJsonAtomic 写回」，而 readSettings 读不出来时返回 {}，
// 一写回整个文件就只剩刚改的那一项，dataDir、models、comfyHome 全丢，下次启动连数据文件夹都找不到。
// 最常见的读不出来是开头带 UTF-8 BOM（PowerShell 5 的 Set-Content -Encoding utf8 会写），所以读的时候先去掉 BOM。
// 改设置一律走 updateSettingsFile：文件存在却读不出来（或不是一个 JSON 对象）就报错、不写，原文件一个字不动。
//
// 密钥和登录授权（SECRET_KEYS）另存旁边的 credentials.local.json：看普通设置（dataDir、models……）时不会把凭证一起显示出来。
// 读出来仍是合在一起的一份，用的地方不用管；写的时候自动分开。以前写在设置文件里的（或手写进去的）照样认，下次保存、启动 ArtLoom 时挪过去。
// 要看本机设置用 node tools/draw.mjs --settings，凭证只显示填没填。
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from './replace-file.mjs';

export const SECRET_KEYS = ['providerKeys', 'providerLogins', 'civitaiKey'];
export const credentialsFile = file => path.join(path.dirname(file), 'credentials.' + path.basename(file).replace(/^(settings|credentials)\./, ''));
export const stripBom = text => String(text).replace(/^﻿/, '');
export const parseJsonText = text => JSON.parse(stripBom(text));

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
// 读一个文件：{ settings, error }。没有这个文件 → settings = {}、error = null；读不出来 → settings = {}、error = 原因
function loadOne(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { settings: {}, error: null };
    return { settings: {}, error: e.message };
  }
  try {
    const s = parseJsonText(text);
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { settings: {}, error: '不是一个 JSON 对象（要用 { } 包起来）' };
    return { settings: s, error: null };
  } catch (e) { return { settings: {}, error: e.message }; }
}

// 设置文件里还留着的凭证（旧版本或手写的）比凭证文件里的新，以它为准
function merged(settings, secrets) {
  const out = { ...settings };
  for (const k of SECRET_KEYS) if (secrets[k] !== undefined) out[k] = plain(secrets[k]) && plain(settings[k]) ? { ...secrets[k], ...settings[k] } : settings[k] ?? secrets[k];
  return out;
}
// 设置和凭证合在一起：{ settings, error }，error 只说设置文件；凭证文件读不出来当作没填
export function loadSettingsFile(file) {
  const main = loadOne(file);
  return main.error ? main : { settings: merged(main.settings, loadOne(credentialsFile(file)).settings), error: null };
}

// 读设置给「只读」的地方用：读不出来当作没设置（{}），不报错
export const readSettingsFile = file => loadSettingsFile(file).settings;

// 设置文件有问题时的一句话（页面顶栏、出错提示用）；没问题返回 ''
export function settingsProblem(file) {
  for (const f of [file, credentialsFile(file)]) { const { error } = loadOne(f); if (error) return `本机设置 ${path.basename(f)} 无法读取（${error}），先修好它；在那之前 ArtLoom 不会改它`; }
  return '';
}

// 改设置：fn(s) 直接改 s（也可以返回一个新对象），改完原子写回，返回写进去的设置。
// 文件存在却读不出来就抛错，不写：宁可这一次存不上，也不能把整个设置冲掉
export function updateSettingsFile(file, fn) {
  const keyFile = credentialsFile(file), main = loadOne(file), secrets = loadOne(keyFile), error = main.error || secrets.error, settings = merged(main.settings, secrets.settings);
  if (error) throw new Error(`本机设置 ${path.basename(main.error ? file : keyFile)} 无法读取（${error}），本次未保存，原文件未改动。请修复（或删除损坏的文件）后重试`);
  const before = JSON.stringify(secrets.settings); // fn 会直接改里面的对象，先记下原样
  const out = fn(settings) ?? settings;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (f, o, mode) => { fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 2) + '\n', { encoding: 'utf8', ...(mode ? { mode } : {}) }); replaceFile(f + '.tmp', f); };
  const pick = want => Object.fromEntries(Object.entries(out).filter(([k]) => SECRET_KEYS.includes(k) === want)), next = pick(true);
  // 先写凭证再写设置：中间断了也只是两边都有，不会丢
  if (JSON.stringify(next) !== before) write(keyFile, next, 0o600);
  write(file, pick(false));
  return out;
}
// 设置文件里还留着凭证的，挪到凭证文件（启动 ArtLoom 时）；读不出来的不动
export function moveCredentials(file) {
  const { settings, error } = loadOne(file);
  if (!error && SECRET_KEYS.some(k => k in settings)) updateSettingsFile(file, () => {});
}
// 给人看的设置：凭证只说填了哪几家，不带内容
export function maskedSettings(file) {
  const { settings, error } = loadSettingsFile(file);
  if (error) throw new Error(settingsProblem(file));
  const has = v => (plain(v) ? !!v.access : !!v);
  return Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, !SECRET_KEYS.includes(k) ? v : plain(v) ? Object.fromEntries(Object.entries(v).map(([id, x]) => [id, has(x) ? '已填写' : '未填写'])) : has(v) ? '已填写' : '未填写']));
}
