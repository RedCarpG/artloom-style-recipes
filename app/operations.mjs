// 配方页的「操作」：对一张出图（或角色的参考图）做的固定动作，像修手、修脸、生成三视图。
//
// 结构是「操作 × 模型 → 模板」：
// - 操作写在这里（OPERATIONS）：叫什么、要什么输入、提示词模板。
// - 每个模型能做哪些操作，写在模型档案（app/defaults/models 或数据文件夹 models/ 里的 *.json）的 operations 里：
//     "operations": { "fix-hand": {}, "fix-face": { "workflow": "qwen-image-2.1-edit" } }
//   空对象 = 手动做（ArtLoom 给裁好的图和提示词，用户自己去即梦这类网页上出图，再拖回来）；
//   写了 workflow = ArtLoom 用 ComfyUI 直接跑那套工作流（workflows/<名字>.json，在「模型」页导入）。
// - 页面上只列当前选的模型支持的操作。以后加新模型：写模型档案的 operations（要跑 ComfyUI 的在「模型」页导入工作流、挂上去），不用改按钮。
//
// 操作的 input：
// - 'region'：在出图里找手或脸（app/crops.py 的检测框），裁出来修，再贴回原图（app/patch.py）。结果记成原图的「后续」。
// - 'ai'：要挑参考图、按角色写提示词的，交给 AI 照项目 skill character-design 的操作模板（.claude/skills/character-design/references/operations.md）写。
// - 'mask'：范围是用户自己圈的（局部重绘），裁出来重画再只在圈的范围里贴回（app/patch.py 的 region、paste-mask）。结果也记成原图的「后续」。
// - 'old'：以前有、现在搬走了的操作，只留名字给旧记录显示。转像素（op: 'pixel'）现在是转换配方的一步（app/convert.mjs），
//   旧的「后续」照常显示（↳ 转像素 · 从 rN 改来），不能再新建。
// 即梦的提示词模板也抄在那份操作模板里，改了这里记得一起改。

export const OPERATIONS = {
  'fix-hand': {
    name: '修手', input: 'region', region: 'hand',
    hint: '把手裁出来放大，只修这只手，修好贴回原图',
    prompt: ({ ref, detail }) => `只修${ref(1)}里这只手：画成一只结构正确的手，拇指加四根手指一共五根，手指长短、关节方向自然，和手腕、袖口接得上。`
      + `手的姿势、手套和指甲的样子、拿着的东西都照${ref(1)}。${detail ? detail + '。' : ''}`
      + `除了手，别的（背景、衣服、画风笔触、颜色、光线）全部不变，构图和大小不变，不要加文字。`,
  },
  'fix-face': {
    name: '修脸', input: 'region', region: 'face', faceRef: true,
    hint: '把脸裁出来，照定稿头像修回原来的脸，修好贴回原图',
    prompt: ({ ref, detail, hasFace }) => `只修${ref(1)}里这张脸${hasFace ? `：脸照${ref(2)}（同一个角色的定稿头像）` : ''}。`
      + `${detail ? detail + '。' : ''}`
      + `脸的朝向和角度、光线、画风笔触照${ref(1)}。除了脸，头发、衣服、背景全部不变，构图和大小不变，不要加文字。`
      + `${hasFace ? `不要画${ref(2)}的背景和画风。` : ''}`,
  },
  // 局部重绘：范围是用户自己在图上圈的（框或涂），不是检测出来的；界面和接口在 public/region.js、app/region.mjs。
  // 本地模型挂工作流（模型档案 operations.inpaint.workflow，自带的是 sdxl-inpaint）；在线模型不看档案，列设置里勾了的、能传参考图的
  inpaint: {
    name: '局部重绘', input: 'mask',
    hint: '在图上自己圈一块，写这块改成什么，只重画这块，贴回原图',
    // 在线模型的提示词：图1 是裁块，图2（marked）是同一块、要改的地方涂了红。text 是用户写的「这块改成什么」
    prompt: ({ ref, text, marked }) => `只改${ref(1)}里${marked ? `${ref(2)}用红色涂出来的那块` : '中间的这一块'}：${String(text || '').trim().replace(/[。.]+$/, '')}。`
      + `${marked ? `${ref(2)}只用来指范围，不要画出红色和红边。` : ''}`
      + `那块外面的地方（背景、人物、衣服、画风笔触、颜色、光线）全部照${ref(1)}不变，构图和大小不变，不要加文字。`,
  },
  pixel: {
    name: '转像素', input: 'old',
    hint: '以前在出图上直接转的严格像素画；现在用转换配方（右键「送去转换…」）',
  },
  turnaround: {
    name: '生成三视图', input: 'ai',
    hint: '按角色当前造型出正面、侧面、背面三视图（一张图里画完）',
  },
  'base-body': {
    name: '生成素体', input: 'ai',
    hint: '在定好的三视图上把衣服换成浅灰色合身训练服，人还是同一个角色，姿势和比例不变',
  },
  expression: {
    name: '表情差分', input: 'ai',
    hint: '定稿头像上一次只改一个表情（闭眼、张嘴……）',
  },
};

// 模型档案支持的操作：[{ id, name, input, hint, workflow? }]，按 OPERATIONS 的顺序
export function modelOps(profile) {
  const ops = profile?.operations || {};
  return Object.entries(OPERATIONS).filter(([id]) => id in ops)
    .map(([id, o]) => ({ id, name: o.name, input: o.input, region: o.region, hint: o.hint, ...(ops[id]?.workflow ? { workflow: ops[id].workflow } : {}) }));
}

// 提示词里怎么指第几张参考图：ComfyUI（Qwen）用 <imageN>，即梦这类用「图N」
export const refOf = profile => /<image/i.test(profile?.refSyntax || '') ? n => `<image${n}>` : n => `图${n}`;

// 角色卡里和这个操作有关的特征。修脸：眼睛、标志、脸（这些不随造型变）。
// 修手不加：手套、指甲跟着造型变，配方的当前造型不一定是这张图画的（比如图上画的是无指手套，配方造型却是金属手套），照图1最稳
export function opDetail(op, character) {
  if (!character) return '';
  const traits = character.traits || [];
  const pick = parts => traits.filter(t => parts.includes(t.part)).map(t => t.text.replace(/[。；;]+$/, ''));
  if (op === 'fix-face') return pick(['眼睛', '标志', '脸']).join('；');
  return '';
}

// 修脸用的定稿头像：角色参考图里名字带 portrait-front 的，没有就带 portrait 的
export function faceRefOf(character) {
  const refs = (character?.refs || []).map(r => r.file);
  return refs.find(f => /portrait-front/i.test(f)) || refs.find(f => /portrait/i.test(f)) || null;
}
