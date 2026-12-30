// 数据文件夹在哪、默认的模型档案和工作流在哪。ArtLoom（server.mjs）和出图命令（tools/draw.mjs）都用这里。
// 用户数据（角色、风格、配方、出图、收藏）在数据文件夹里，默认是项目的 data/（不进 git）。按这个顺序找：
//   1. 环境变量 RECIPE_DATA（测试、临时试验用）
//   2. app/settings.local.json 的 dataDir（tools/setup.ps1 -DataDir 写的；相对路径按代码仓库的根目录算）。
//      想把数据放别处（比如自己的私有 git 仓库）就写它
//   3. 都没写：项目的 data/
// 只有默认的 data/ 会自动建（createDataDir，拷 examples/data 的示例角色卡）：setup.ps1 建，ArtLoom 第一次启动也建（create: true）。
// 写了 dataDir 却不存在就报错，不会悄悄建一个空的（数据仓库没拉下来时，空文件夹会让人以为数据丢了）。
// 命令行：node app/datadir.mjs --create <文件夹> [--empty] [--save]
// 模型档案（models/）和 ComfyUI 工作流（workflows/）不是个人数据：默认的在 app/defaults/，
// 数据文件夹里同名的文件盖过默认的，多出来的就是用户自己加的；改档案、导入工作流都写进数据文件夹。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettingsFile, updateSettingsFile } from './settings-file.mjs';

export const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(APP_DIR, '..');
export const DEFAULTS = path.join(APP_DIR, 'defaults');
export const SETTINGS_FILE = path.join(APP_DIR, 'settings.local.json');
export const EXAMPLE_DATA = path.join(ROOT, 'examples', 'data');


// 默认的数据文件夹：项目的 data/
export const defaultDataDir = (root = ROOT) => path.join(root, 'data');

// 找到就返回绝对路径；找不到抛出一句能照着做的错。
// create：默认的 data/ 还没有时新建（拷示例），记进 createdDataDirs（ArtLoom 启动时用）；写了 RECIPE_DATA、dataDir 的不建
export function resolveDataDir({ env = process.env, settingsFile = env.RECIPE_SETTINGS || SETTINGS_FILE, root = ROOT, create = false } = {}) {
  let dir = env.RECIPE_DATA, from = '环境变量 RECIPE_DATA';
  if (!dir) {
    // 设置文件在、却读不出来：报错，不悄悄落回 data/（那样会建一个空的示例数据文件夹，看着像数据丢了）
    const { settings: s, error } = loadSettingsFile(settingsFile);
    if (error) throw new Error(`本机设置无法读取：${settingsFile}（${error}）。修好它再启动；里面的 dataDir 指到数据文件夹`);
    if (s.dataDir) { dir = path.resolve(root, s.dataDir); from = `${path.relative(root, settingsFile) || settingsFile} 的 dataDir`; }
  }
  if (!dir) {
    dir = defaultDataDir(root);
    if (!fs.existsSync(dir)) {
      if (!create) throw new Error(`数据文件夹尚未创建：${dir}。双击「启动 ArtLoom.cmd」或「安装作图环境.cmd」会建好（带一张示例角色卡）；`
        + '想放别处（比如自己的私有 git 仓库），运行 tools\\setup.ps1 -DataDir <文件夹>，或在 app/settings.local.json 里写 "dataDir"。');
      createDataDir(dir);
      return markCreated(dir);
    }
  }
  dir = path.resolve(dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`数据文件夹不存在：${dir}（${from}）。路径写错了，或者数据仓库还没拉下来：`
    + '先拉下来，或者运行 tools\\setup.ps1 -DataRepo <地址> -DataDir <文件夹>。');
  return dir;
}
// 这次启动刚建的数据文件夹（ArtLoom 打一行日志用）
export const createdDataDirs = new Set();
const markCreated = dir => { createdDataDirs.add(dir); return dir; };

// 默认的和数据文件夹里的放一起：同名的数据文件夹优先。返回 [{ id, file, from: 'data' | 'default' }]
export function layeredFiles(data, kind, filter = n => n.endsWith('.json')) {
  const out = new Map();
  for (const [base, from] of [[path.join(DEFAULTS, kind), 'default'], [path.join(data, kind), 'data']]) {
    if (!fs.existsSync(base)) continue;
    for (const n of fs.readdirSync(base).filter(filter)) out.set(n, { name: n, file: path.join(base, n), from });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// 某个名字的文件在哪：数据文件夹有就用它，没有就用默认的；都没有返回 null
export function layeredPath(data, kind, name) {
  for (const base of [path.join(data, kind), path.join(DEFAULTS, kind)]) {
    const p = path.resolve(base, name);
    if (!p.startsWith(path.resolve(base) + path.sep)) return null;
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// 新建一个数据文件夹：characters/、styles/、recipes/、favorites.json、.gitignore；example = true 时把 examples/data 的示例拷进去。
// 文件夹已经有东西就不动（抛错），免得盖掉别人的数据。返回绝对路径
export function createDataDir(dir, { example = true } = {}) {
  dir = path.resolve(ROOT, dir);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} 里已经有东西了，不在这里新建（要用它就直接设成 dataDir）`);
  fs.mkdirSync(dir, { recursive: true });
  if (example && fs.existsSync(EXAMPLE_DATA)) fs.cpSync(EXAMPLE_DATA, dir, { recursive: true });
  for (const d of ['characters', 'styles', 'recipes']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const fav = path.join(dir, 'favorites.json');
  if (!fs.existsSync(fav)) fs.writeFileSync(fav, '{ "files": [] }\n');
  const ign = path.join(dir, '.gitignore');
  if (!fs.existsSync(ign)) fs.writeFileSync(ign, '.chat/\n.cache/\n**/_deleted/\n*.tmp\n');
  return dir;
}

// 把 dataDir 写进本机设置（别的设置原样留着）
export function saveDataDirSetting(dir, settingsFile = SETTINGS_FILE) {
  return updateSettingsFile(settingsFile, s => { s.dataDir = path.resolve(ROOT, dir); }).dataDir;
}

// 命令行：tools/setup.ps1 用。node app/datadir.mjs --create <文件夹> [--empty] [--save]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), i = a.indexOf('--create');
  if (i < 0 || !a[i + 1]) { console.error('用法：node app/datadir.mjs --create <文件夹> [--empty] [--save]'); process.exit(2); }
  try {
    const dir = createDataDir(a[i + 1], { example: !a.includes('--empty') });
    if (a.includes('--save')) saveDataDirSetting(dir, process.env.RECIPE_SETTINGS || SETTINGS_FILE);
    console.log(dir);
  } catch (e) { console.error(e.message); process.exit(1); }
}
