// 本机设置文件（app/settings.local.json，测试用 RECIPE_SETTINGS 换成临时文件）怎么读、怎么安全地改。
// 不依赖 paths.mjs（那里一导入就去找数据文件夹），datadir.mjs、tools/draw.mjs 也能用。
//
// 为什么单独一个模块：以前到处是「readSettings() → 改一项 → writeJsonAtomic 写回」，而 readSettings 读不出来时返回 {}，
// 一写回整个文件就只剩刚改的那一项，dataDir、models、comfyHome 全丢，下次启动连数据文件夹都找不到。
// 最常见的读不出来是开头带 UTF-8 BOM（PowerShell 5 的 Set-Content -Encoding utf8 会写），所以读的时候先去掉 BOM。
// 改设置一律走 updateSettingsFile：文件存在却读不出来（或不是一个 JSON 对象）就报错、不写，原文件一个字不动。
import fs from 'node:fs';
import path from 'node:path';
import { replaceFile } from './replace-file.mjs';

export const stripBom = text => String(text).replace(/^﻿/, '');
export const parseJsonText = text => JSON.parse(stripBom(text));

// 读设置：{ settings, error }。没有这个文件 → settings = {}、error = null；读不出来 → settings = {}、error = 原因
export function loadSettingsFile(file) {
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

// 读设置给「只读」的地方用：读不出来当作没设置（{}），不报错
export const readSettingsFile = file => loadSettingsFile(file).settings;

// 设置文件有问题时的一句话（页面顶栏、出错提示用）；没问题返回 ''
export function settingsProblem(file) {
  const { error } = loadSettingsFile(file);
  return error ? `本机设置 ${path.basename(file)} 无法读取（${error}），先修好它；在那之前 ArtLoom 不会改它` : '';
}

// 改设置：fn(s) 直接改 s（也可以返回一个新对象），改完原子写回，返回写进去的设置。
// 文件存在却读不出来就抛错，不写：宁可这一次存不上，也不能把整个设置冲掉
export function updateSettingsFile(file, fn) {
  const { settings, error } = loadSettingsFile(file);
  if (error) throw new Error(`本机设置 ${path.basename(file)} 无法读取（${error}），本次未保存，原文件未改动。请修复（或删除损坏的文件）后重试`);
  const out = fn(settings) ?? settings;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
  replaceFile(tmp, file);
  return out;
}
