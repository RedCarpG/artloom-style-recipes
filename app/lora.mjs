// 角色页「导出训练集」：按造型挑图（参考图 + 评分 8 分以上、没修过的出图），每张图配一个同名 .txt 标注，
// 导出到一个文件夹，或者打包成 zip。只导出，不训练。
// 标注写法：英文标签（danbooru 风格，SDXL / NoobAI 这类底模用）：触发词, 造型, 图类。比如「cirra, combat outfit, full body, standing, front view」。
// 图类按参考图说明认（views.mjs），出图写「<风格> style」，要了标题字的加 text。页面上显示的中文图类（type）只给人看，不进标注。
import fs from 'node:fs';
import path from 'node:path';
import { viewFromNote, VIEW_TAGS } from './views.mjs';

export const GOOD_SCORE = 8; // 出图默认选上的分数线（含 8 分）：只看我的评分，只有 AI 评分的不默认选

// 触发词：角色卡写了 trigger 就用它，否则用英文名（id 或名字里的字母数字），都没有就叫 character
export function defaultTrigger(c) {
  if (c?.trigger) return String(c.trigger).trim();
  for (const s of [c?.id, c?.name]) {
    const t = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (t) return t;
  }
  return 'character';
}

// 参考图说明的第一句当图类：「全身正面（2K），不穿外套」→「全身正面」；
// 第一句太短（「头像」「全身」）就带上第二句：「头像，侧面（朝画面左）」→「头像, 侧面」，「看……」这种说明不带
// 没写说明就用文件名认出来的图类
export function refType(note, fallback = '参考图') {
  const parts = String(note || '').split(/[，,：:；;。\n]/).map(t => t.replace(/[（(][^）)]*[）)]/g, '').trim());
  let t = parts[0] || '';
  if (t && t.length <= 2 && parts[1] && !/^看/.test(parts[1]) && parts[1].length <= 8) t += ', ' + parts[1];
  return t && t.length <= 16 ? t : fallback;
}

const lookByName = (c, name) => name ? (c.looks || []).find(l => l.id === name || l.name === name) || null : null;
// 一版画的是哪套衣服：写了 version.look 就按它；没写就看这一版上传的角色参考图在哪个造型文件夹里
// （refs/<造型文件夹>/… 或关联文件夹的 @folder/<子文件夹>/…）。只用了共用图的，按配方的造型；用了两套的，不知道是哪套
export function lookOfVersion(c, r, v) {
  if (v?.look) return lookByName(c, v.look);
  const pre = `${c._dir}/`, found = new Set();
  for (const u of v?.uploads || []) {
    const f = String(u.file || '');
    if (!f.startsWith(pre)) continue;
    const m = /^refs\/([^/]+)\/[^/]+$/.exec(f.slice(pre.length)) || /^@folder\/([^/]+)\/[^/]+$/.exec(f.slice(pre.length));
    if (!m) continue;
    const l = (c.looks || []).find(x => x.kind !== 'base' && (x.folder === m[1] || (x.linkFolder ?? x.folder) === m[1]));
    if (l) found.add(l);
  }
  if (found.size > 1) return null;
  return found.size ? [...found][0] : lookByName(c, r.look);
}
// 画面要求里要了标题字的：标注加 text（训练前可以按这个剔掉，或者让触发词别学字）；页面上显示「画面有文字」
const first = t => String(Array.isArray(t) ? t[0] ?? '' : t ?? '').split(/[，,；;。\n]/)[0].replace(/[（(][^）)]*[）)]/g, '').trim();
const hasText = v => { const t = first(v?.intent?.['文字']); return !!t && !/^(无|没有|不要|不加|不写)/.test(t); };
// 英文的小写标签：只留字母数字，别的换成空格
const enTag = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// 造型的英文标签：写了 tag 就用它；不然从英文 id 或文件夹名（02-combat → combat）来，后面加 outfit；都是中文就只写 outfit
export function lookTagOf(l) {
  if (!l) return '';
  if (l.tag) return String(l.tag).trim();
  const w = [l.id, String(l.folder || '').replace(/^\d+[-_ ]*/, '')].map(enTag).find(Boolean);
  return l.kind === 'base' ? 'nude, mannequin' : w ? `${w} outfit` : 'outfit';
}
// 风格的英文标签：写了 tag 就用它，不然用英文 id（painterly-splash → painterly splash style）
const styleTagOf = s => s?.tag ? String(s.tag).trim() : enTag(s?.id) ? `${enTag(s.id)} style` : '';

// 候选图：[{ src（data 里的相对路径）, kind: 'ref' | 'run', type, caption, checked, score?, from? }]
// - 参考图：这个造型的，加上共用的（没标造型的）；挑的是素体时只要素体的。默认都选上
// - 出图：这个角色的配方里、画的是这套衣服的那几版（按每一版的参考图认），提示词直接出的图（修手、修脸出的不要）。
//   我评了 GOOD_SCORE 分以上的默认选上，其余（只有 AI 评分的、分低的、没评的）列出来不选
export function loraCandidates({ character: c, recipes = [], styles = [], lookId, trigger, viewOfFile = () => null, viewLabel = () => null }) {
  const looks = c.looks || [];
  const look = looks.find(l => l.id === lookId) || looks.find(l => l.kind !== 'base') || looks[0] || null;
  const trig = String(trigger || '').trim() || defaultTrigger(c);
  const lookTag = lookTagOf(look);
  // 共用的参考图（大多是头像）不写造型：这套衣服在图里看不到，写了反而让训练把别的衣服记成这套
  const cap = (type, shared = false) => [trig, shared ? '' : lookTag, type].filter(Boolean).join(', ');
  const items = [];
  const outfits = looks.filter(l => l.kind !== 'base');
  for (const ref of [...(c.refs || []), ...(c._folderRefs || [])]) {
    const mine = look ? ref.look === look.id : true;
    const shared = !ref.look && look?.kind !== 'base';
    if (!mine && !shared) continue;
    // 图类：说明里写的优先（人看过图写的），再看文件名。拼好的设定表是好几张图拼的，默认不勾（训练集要单张的图）
    const view = viewFromNote(ref.note) || viewOfFile(ref.file);
    const type = refType(ref.note, viewLabel(view) || '参考图');
    items.push({ src: `${c._dir}/${ref.file}`, kind: 'ref', type, caption: cap(VIEW_TAGS[view] || '', !mine), checked: view !== 'character-sheet' && ref.view !== 'character-sheet', note: ref.note || '', shared: !mine });
  }
  if (look?.kind !== 'base') {
    for (const r of recipes) {
      if (r.character !== c.id || r._error) continue;
      const style = styles.find(s => s.id === r.style);
      const styleTag = styleTagOf(style);
      for (const v of r.versions || []) {
        // 按这一版画的衣服算（配方中途换了衣服的，前几版不算后来那套）。认不出的：角色只有一套衣服时算这一套，否则不列
        const vl = lookOfVersion(c, r, v);
        if (vl ? vl.id !== look?.id : outfits.length > 1 || (r.look && lookByName(c, r.look)?.id !== look?.id)) continue;
        const text = hasText(v);
        const type = [style ? `${style.name}风格插画` : '插画', text ? '画面有文字' : ''].filter(Boolean).join(' · ');
        const caption = cap([styleTag, text ? 'text' : ''].filter(Boolean).join(', '));
        for (const x of r.runs || []) {
          if (x.version !== v.id || x.from || x.op) continue;
          // 默认只选「我」评了 8 分以上的；只有 AI 评分的列出来，不默认选（AI 分和我的分常差 1～2 分）
          const score = x.score ?? x.aiScore ?? null, mine = x.score != null;
          items.push({ src: `${r._dir}/${x.file}`, kind: 'run', type, caption, checked: mine && x.score >= GOOD_SCORE,
            score, mine, from: `${r.name || r.id} · ${x.version} · ${x.id}` });
        }
      }
    }
  }
  // 分高的出图排前面
  items.sort((a, b) => (a.kind === b.kind ? (a.kind === 'run' ? (b.score ?? -1) - (a.score ?? -1) : 0) : a.kind === 'ref' ? -1 : 1));
  return { look: look ? { id: look.id, name: look.name, kind: look.kind } : null, trigger: trig, goodScore: GOOD_SCORE, items };
}

// 导出的文件名：01_原名.png + 01_原名.txt。编号保证不重名，也保住挑图时的顺序
export function exportNames(items) {
  return items.map((it, i) => {
    const base = path.posix.basename(String(it.src));
    const ext = path.posix.extname(base).toLowerCase();
    const stem = base.slice(0, base.length - ext.length).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 60) || 'image';
    const n = String(i + 1).padStart(Math.max(2, String(items.length).length), '0');
    return { image: `${n}_${stem}${ext}`, text: `${n}_${stem}.txt` };
  });
}

// ---- zip（只存不压：图片本来就压过了，省事也快）----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// entries: [{ name, data: Buffer }]，名字按 UTF-8 存（第 11 位标志），中文文件名解压出来不乱码
export function makeZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), data = e.data, crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
    if (offset > 0xffffffff) throw new Error('图太多了，zip 超过 4GB，请改成导出到文件夹');
  }
  const cenSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

// 导出到文件夹：在用户选的文件夹里新建一个子文件夹放进去（重名就加 -2、-3），不碰里面已有的东西
export function writeFolder(destRoot, folderName, files) {
  let dir = path.join(destRoot, folderName);
  for (let k = 2; fs.existsSync(dir); k++) dir = path.join(destRoot, `${folderName}-${k}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.data);
  return dir;
}
