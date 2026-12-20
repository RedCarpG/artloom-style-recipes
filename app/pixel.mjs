// 像素画：风格卡的像素画要求（style.json 的 pixel），和「转像素」用的转换器在哪。
//
// 风格卡写了 pixel 就是像素画风格：
//   "pixel": { "size": [64, 64], "colors": 16, "outline": "dark", "cutBg": true }
//   size = 画布多少格（原尺寸，宽×高）；colors = 调色板最多几种颜色；outline = 描边：dark（比填色暗一档）、black、none；
//   cutBg = 转像素时去掉纯色背景（变透明），提示词里也要纯色背景。
// 配方提示词里的像素画要求按它生成（pixelPrompt），风格页显示、能复制；新建转换配方（app/convert.mjs）时选了这张风格卡，
// 「转像素」那一步的颜色数、去不去背景按它填。
//
// 转换器不在本项目：用可选的 img-inspect skill 的 look.py（pixel 子命令，规则和真实图验证记录在那个 skill 的
// references/pixel-art.md）。转换规则在那个 skill 里维护，抄一份进来会分叉，所以这里只负责找到它、调用它（app/pixel.py）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './datadir.mjs';

export const OUTLINES = { dark: '深色描边', black: '黑色描边', none: '不描边' };
export const PIXEL_DEFAULT = { size: [64, 64], colors: 16, outline: 'dark' };

const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };

// 页面、AI 写来的各种写法理成 { size: [w, h], colors, outline }；null / false / 空 = 不是像素画风格（返回 null）
export function normPixel(p) {
  if (!p) return null;
  if (p === true) return { ...PIXEL_DEFAULT, size: [...PIXEL_DEFAULT.size] };
  if (typeof p !== 'object') throw new Error('像素画要求要写成 { size, colors, outline }');
  let size = p.size;
  if (typeof size === 'string') size = size.split(/[x×*,\s]+/i).filter(Boolean);
  if (typeof size === 'number') size = [size, size];
  if (!Array.isArray(size) || !size.length) size = PIXEL_DEFAULT.size;
  const w = int(size[0], 8, 512), h = int(size[1] ?? size[0], 8, 512);
  if (!w || !h) throw new Error('画布大小要写成两个数（宽×高，8～512 格）');
  const colors = p.colors == null || p.colors === '' ? PIXEL_DEFAULT.colors : int(p.colors, 2, 64);
  if (!colors) throw new Error('颜色数要写成 2～64 的数');
  const outline = p.outline in OUTLINES ? p.outline : PIXEL_DEFAULT.outline;
  return { size: [w, h], colors, outline, ...(p.cutBg ? { cutBg: true } : {}) };
}

// 出一张 long 像素长边的图时，每格大约多少像素
// 去掉纯色背景时，和背景色差多少（Lab ΔE）以内算背景。实测：深青灰背景 + 黑衣服，12 就开始挖进外套，8 两张都干净
export const CUT_BG_TOL = 8;

export const cellPx = (spec, long = 1024) => Math.max(1, Math.round(long / Math.max(...spec.size)));

// 写进配方提示词的像素画要求。zh 给即梦这类中文模型（放进提示词的「风格」一段），en / negative 给 SD 系（ComfyUI）的标签写法
export function pixelPrompt(spec) {
  const s = normPixel(spec);
  if (!s) return null;
  const [w, h] = s.size;
  const zhOutline = { dark: '轮廓用 1 格宽的深色描边（比相邻填色暗一档，不用纯黑）', black: '轮廓用 1 格宽的黑色描边', none: '不描边，靠色块明暗分出轮廓' }[s.outline];
  const enOutline = { dark: '1px dark outline', black: '1px black outline', none: 'no outline' }[s.outline];
  return {
    zh: `严格像素画：画布 ${w}×${h} 格，每格是一个纯色方块，格子一样大、对齐网格（出 1024 的图时每格约 ${cellPx(s)} 像素）；`
      + `全图不超过 ${s.colors} 种颜色；不要抗锯齿、渐变、模糊、噪点和半透明边缘；${zhOutline}。`
      + (s.cutBg ? '背景是一种纯色、不要场景，颜色和角色身上的都拉开（不深不浅的中间色，比如绿色）。' : ''),
    en: `pixel art, ${w}x${h} sprite, limited palette, ${s.colors} colors, flat colors, hard edges, no anti-aliasing, ${enOutline}`
      + (s.cutBg ? ', simple background, plain background, green background' : ''),
    negative: 'anti-aliasing, blurry, gradient, smooth shading, soft edges, jpeg artifacts, noise, painterly, 3d render',
  };
}

// 找 look.py：环境变量 RECIPE_LOOK_PY → 本机设置 lookPy → 已装的 skill（Claude、Codex）。
// 返回 { path } 或 { path: null, tried }（页面上按钮变灰，悬停说去哪装）
// 那个 skill 改过名（image-inspection → img-inspect），旧名也认：本机的 skill 链接还没换过来时照样找得到。
const LOOK_SKILLS = ['img-inspect', 'image-inspection'];
export function findLookPy({ env = process.env, settings = {}, home = os.homedir() } = {}) {
  const explicit = env.RECIPE_LOOK_PY || settings.lookPy;
  const tried = explicit ? [path.resolve(ROOT, explicit)] : ['.claude', '.agents'].flatMap(base =>
    LOOK_SKILLS.map(skill => path.join(home, base, 'skills', skill, 'scripts', 'look.py')));
  const hit = tried.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  return hit ? { path: hit } : { path: null, tried };
}

export const LOOK_MISSING = '「转像素」要用像素画转换器 look.py（img-inspect skill 里的脚本，可选，不装不影响别的功能），这台电脑上没找到。'
  + '有的话把那个 skill 放进 ~/.claude/skills 或 ~/.agents/skills，或者在 app/settings.local.json 里写 "lookPy": "<look.py 的路径>"，重启 ArtLoom';
