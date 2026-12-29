// 角色页「设定图」的「生成…」：按项目 skill character-design 的操作模板（.claude/skills/character-design/references/operations.md）
// 挑参考图、填提示词。只算方案，不出图；出图走 tools/draw.mjs（server.mjs 的 /api/draw）。
// 模板改了要和 operations.md 一起改。
//
// sheetPlan(card, { op, look, variant, expression, outfit, inspo, dims, style }) → {
//   refs: [{ file（数据文件夹里的相对路径）, role（这张管什么）, view }], prompt（用「图N」写）, ratio, hiRes（要高分辨率：页面选模型最大的一档）,
//   target: { look, view }（存进哪个造型、记成什么图类；新造型 look 是空的、newLook: true）, note（存进去时的说明）, missing: [缺的图],
//   style（提示词是哪种写法：multi-ref 中文多图 / tags-en 英文标签）, promptTodo?（英文标签版还缺什么要补，页面提示一句） }
// style = 'tags-en'（模型能力的 promptStyle，NoobAI 这类）：提示词换成英文标签的画面结构，见下面 tagPrompt
// op = 'outfit'（新造型）：outfit 是一句想要的衣服，inspo 是用户给的衣服参考图（数据文件夹里的相对路径，只学款式）
// card 是 /api/library 里的角色（refs 带 _view，_dir 是 characters/<id>）。dims(rel) → [宽, 高] 或 null。

export const EXPRESSIONS = [
  ['闭眼', '把图1里{who}的眼睛闭上'],
  ['张嘴说话', '把图1里{who}的嘴张开一点，像在说话，露一点上牙'],
  ['微笑', '让图1里的{who}微笑：嘴角上扬，眼睛弯一点'],
  ['生气', '让图1里的{who}生气：眉头皱起，嘴抿紧'],
  ['惊讶', '让图1里的{who}惊讶：眼睛睁大，嘴微微张成小圆形'],
  ['害羞', '让图1里的{who}害羞：脸颊泛红，视线往下'],
];

const RATIOS = [[1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [21, 9]];
export function nearRatio(w, h, fallback = '16:9') {
  if (!(w > 0 && h > 0)) return fallback;
  const r = w / h;
  const [a, b] = RATIOS.reduce((best, x) => Math.abs(Math.log(x[0] / x[1] / r)) < Math.abs(Math.log(best[0] / best[1] / r)) ? x : best);
  return `${a}:${b}`;
}

// 提示词里怎么指第几张参考图：即梦写「图N」，Qwen-Image 这类（模型档案 refSyntax 写了 <image1>）写 <imageN>
export function toRefSyntax(prompt, refSyntax) {
  return /<image/i.test(refSyntax || '') ? prompt.replace(/图(\d+)/g, '<image$1>') : prompt;
}

// 只认英文 danbooru 标签的本地模型（NoobAI 这类 SDXL，模型能力的 promptStyle 是 tags-en）：
// 不能用文字点名「图1、图2」，角色卡又是中文写的，这里只填画面结构（几个视图、站姿、背景、表情），
// 角色的样子（发色、眼睛、衣服）留给用户或「让 AI 改」补成英文标签（promptTodo 说一句）。参考图有就接 IP-Adapter。
const TAG_HEAD = 'masterpiece, best quality, newest, safe, solo';
const TAG_EXPR = { 闭眼: 'closed eyes', 张嘴说话: 'open mouth, talking, upper teeth', 微笑: 'smile', 生气: 'angry, frown, closed mouth', 惊讶: 'surprised, wide-eyed, open mouth', 害羞: 'blush, embarrassed, looking down' };
const TAG_BODY = {
  turnaround: 'character sheet, reference sheet, multiple views, turnaround, front view, side view, from side, back view, from behind, full body, standing, arms at sides, same height, orthographic',
  'head-turnaround': 'character sheet, multiple views, turnaround, head and shoulders, portrait, front view, three-quarter view, profile, from side, from behind, expressionless, closed mouth',
  live2d: 'full body, standing, front view, straight-on, looking at viewer, a-pose, arms away from body, feet apart, hair behind back, expressionless, closed mouth, no shadow',
  'base-body': 'character sheet, multiple views, turnaround, front view, side view, back view, full body, standing, grey shirt, short sleeves, grey shorts, tight clothes, grey footwear',
  'base-body:mannequin': 'character sheet, multiple views, turnaround, front view, side view, back view, full body, standing, mannequin, grey skin, featureless body, matte, barefoot',
  outfit: 'full body, standing, front view, looking at viewer, arms at sides, character sheet',
};
function tagPrompt(op, { variant, expression } = {}) {
  if (op === 'expression') {
    const e = TAG_EXPR[expression];
    return { prompt: `${TAG_HEAD}, portrait, upper body, looking at viewer${e ? ', ' + e : ''}, white background, simple background`,
      todo: e ? '' : `表情「${expression || ''}」还没写成英文标签` };
  }
  const body = TAG_BODY[op === 'base-body' && variant === 'mannequin' ? 'base-body:mannequin' : op];
  return body ? { prompt: `${TAG_HEAD}, ${body}, white background, simple background`, todo: op === 'outfit' ? '想要的衣服还没写成英文标签' : '' } : null;
}

const clean = s => String(s || '').trim().replace(/[。；;，,\s]+$/, '');
// 按句号、分号切开，逗号不切（「发型：长发在右耳下扎成粗的低马尾，黑色发圈，……」整句留住）
const sentences = t => String(t || '').split(/[。；;\n]/).map(x => x.trim()).filter(Boolean);
const isMannequin = f => /mannequin|人台/i.test(`${f.file} ${f.note || ''}`);

export function sheetPlan(card, { op, look: lookId, variant, expression, outfit, inspo = [], dims = () => null, style = '' } = {}) {
  const refs = [...(card.refs || []), ...(card._folderRefs || [])].map(f => ({ ...f, rel: `${card._dir}/${f.file}` }));
  const looks = card.looks || [];
  const look = looks.find(l => l.id === lookId && l.kind !== 'base') || looks.find(l => l.kind !== 'base');
  const base = looks.find(l => l.kind === 'base');
  const who = card.name || '角色';
  const of = (lk, view) => refs.find(f => f.look === lk && f._view === view);
  // 正脸：共用的优先，再找这个造型的、任何一张
  const face = refs.find(f => !f.look && f._view === 'portrait-front') || (look && of(look.id, 'portrait-front')) || refs.find(f => f._view === 'portrait-front');
  const out = [], missing = [];
  const add = (f, role) => { if (f) out.push({ file: f.rel, role, view: f._view || null }); return f ? `图${out.length}` : null; };
  const ratioOf = f => { const d = f && dims(f.rel); return d ? nearRatio(d[0], d[1]) : null; };
  let prompt = '', ratio = '16:9', target = null, note = '', hiRes = false;
  // 只在一边的特征（泪痣这类）：按角色卡自己的左右写进提示词；手上的不算（手的姿势各视图不一样）
  const sidedTraits = (card.traits || []).filter(t => /[左右]/.test(String(t.text).replace(/左右/g, '')) && !/手/.test(t.part || '')).map(t => clean(t.text));

  if (op === 'turnaround') {
    if (!look) return { error: '这个角色还没有服装造型' };
    const front = of(look.id, 'fullbody-front'), back = of(look.id, 'fullbody-back'), side = of(look.id, 'fullbody-side');
    if (!front) missing.push(`「${look.name}」的正面全身`);
    if (!back) missing.push(`「${look.name}」的背面全身`);
    const r1 = add(front, '正面全身：服装照它');
    const rb = add(back, '背面全身：背面的样子照它');
    const rs = add(side, '侧面全身：侧面的样子照它');
    const rf = add(face, '正脸：脸照它');
    const body = [r1, rb, rs].filter(Boolean);
    const span = body.length > 1 ? `${body[0]}到${body[body.length - 1]}` : body[0] || '参考图';
    prompt = `画${span}同一个角色的服装设定图${rf ? `，脸照${rf}` : ''}。纯白背景，从左到右：正面、正侧面（脸朝画面左）、背面三个全身像。`
      + 'A 字站姿，双臂自然下垂、离开身体约 30 度，双脚平行；三个人一样高，头顶和脚底对齐，正交视角。'
      + `服装同${r1 || '参考图'}：${clean(look.promptBlock || look.outfit) || '照参考图'}。`
      + `头发长度照${r1 || '参考图'}，三个视图一样长${rb ? `，背面的头发照${rb}` : ''}。不要文字、道具、背景。`;
    target = { look: look.id, view: 'body-turnaround' };
    note = `全身三视图（${look.name}）：正面、正侧面朝画面左、背面，A 字站姿，三个人一样高`;
  } else if (op === 'head-turnaround') {
    // 头部三视图：正面、四分之三侧、正侧面、背面的头和肩，一张图里画完（见 operations.md「生成头部三视图」）
    if (!look) return { error: '这个角色还没有服装造型' };
    const turn = of(look.id, 'body-turnaround') || of(look.id, 'fullbody-back');
    const side = of(look.id, 'portrait-side') || refs.find(f => !f.look && f._view === 'portrait-side');
    if (!face) missing.push('定稿的正脸头像');
    if (!of(look.id, 'body-turnaround')) missing.push(`「${look.name}」的全身三视图（看后脑和背面的头发${turn ? '，先用背面全身代替' : ''}）`);
    const rf = add(face, '正脸：脸照它');
    const rt = add(turn, turn?._view === 'body-turnaround' ? '全身三视图：发型、发饰、背面的头发照它' : '背面全身：背面的头发照它');
    const rs = add(side, '侧脸：侧面轮廓照它');
    const hair = sentences(look.promptBlock || look.outfit).find(x => /^发型/.test(x));
    prompt = `画${rf || '参考图'}同一个角色的头部设定图，脸照${rf || '参考图'}，发型、发色、头上的配饰${rt ? `照${rt}` : '照参考图'}${hair ? `（${hair}）` : ''}。`
      + '纯白背景，从左到右四个头像：正面、四分之三侧面（脸朝画面左）、正侧面（脸朝画面左）、背面，都只画到肩膀和锁骨。'
      + '四个头一样大，头顶、眼睛、下巴在同一条水平线上；平视、正交视角，没有透视变形，侧面是整个头转过去、不是扭脖子。'
      + `四个视图同一个平静的表情，不笑。头发长度、分缝、刘海、发色分布四个视图对得上，背面画清后脑头发的走向${rs ? `，侧面轮廓照${rs}` : ''}。`
      + (sidedTraits.length ? `只在一边的按角色自己的左右：${sidedTraits.join('；')}。` : '')
      + '不要身体、手、文字、道具。';
    target = { look: look.id, view: 'head-turnaround' };
    note = `头部三视图（${look.name}）：正面、四分之三侧、正侧面朝画面左、背面，只画头和肩，四个头一样大`;
  } else if (op === 'live2d') {
    // Live2D 立绘：给 Live2D 拆图层用的正面全身（见 operations.md「生成 Live2D 立绘」）。
    // 要的是「拆得开」：A 字站姿、手离开身体、头发不挡身体，白底无投影；竖图 2:3（手臂张开要横向的地方，9:16 人会被挤小）
    if (!look) return { error: '这个角色还没有服装造型' };
    const front = of(look.id, 'fullbody-front'), turn = of(look.id, 'body-turnaround');
    if (!front && !turn) missing.push(`「${look.name}」的正面全身或全身三视图`);
    if (!face) missing.push('定稿的正脸头像');
    const r1 = add(front || turn, front ? '正面全身：服装照它' : '全身三视图：服装照最左边的正面');
    const rf = add(face, '正脸：脸照它');
    prompt = `画${r1 || '参考图'}同一个角色的 Live2D 拆图层用立绘${rf ? `，脸照${rf}` : ''}。正面全身，平视、正交视角，人在画面正中，从头顶到脚底完整入画。`
      + 'A 字站姿：双臂伸直、离开身体约 30 度，手指自然张开，手不挡脸和身体；双脚平行、和肩同宽。'
      + '头发垂在身后和肩两侧，不飘到身体前面挡住手臂和衣服；配饰不挡住脸和身体。'
      + `服装同${r1 || '参考图'}${r1 && !front ? '的正面' : ''}：${clean(look.promptBlock || look.outfit) || '照参考图'}。`
      + '平静的表情，眼睛睁开，嘴闭上。'
      + (sidedTraits.length ? `只在一边的按角色自己的左右：${sidedTraits.join('；')}。` : '')
      + '纯白背景，没有投影，不要文字、道具、特效。';
    ratio = '2:3'; hiRes = true;
    target = { look: look.id, view: 'live2d-front' };
    note = `Live2D 立绘（${look.name}）：正面全身，A 字站姿，手离开身体，头发不挡身体，白底无投影`;
  } else if (op === 'base-body' && variant === 'mannequin') {
    // 人台版：在训练服版素体上只换脖子以下，头不换（实测过，见 character-design skill 的 operations.md「人台版素体」）
    if (!base) return { error: '还没有素体造型：先新建素体造型，放进训练服版素体' };
    const suit = refs.find(f => f.look === base.id && !isMannequin(f) && f._view === 'body-turnaround') || refs.find(f => f.look === base.id && !isMannequin(f));
    const turn = look && of(look.id, 'body-turnaround');
    if (!suit) missing.push('训练服版素体（先出一张普通素体）');
    const r1 = add(suit, '训练服版素体：姿势、比例照它');
    const r2 = add(turn, '这个造型的三视图：脸照它');
    prompt = `只改${r1 || '图1'}三个视图里脖子以下的身体：脖子、躯干、手臂、腿和脚换成一整块浅灰色的服装展示模特表面，完全哑光、不反光、没有高光，像磨砂石膏。`
      + '不穿衣服和鞋，没有关节缝、没有分段，表面平滑连续。胸部是平滑的整体曲面，像服装模特一样没有任何细节；腰、臀、膝盖只用柔和的明暗表现起伏。'
      + `手是简化的浅灰色五指手形。轮廓和${r1 || '图1'}完全一样：肩宽、腰线、臀宽、腿长、手臂长度、姿势和头身比都不变，三个人一样高、脚底对齐。`
      + `头部不变：脸、发型、发色和${r1 || '图1'}一样${r2 ? `，脸照${r2}` : ''}。纯白背景，角色设定参考图，不要文字。`;
    ratio = ratioOf(suit) || '16:9';
    target = { look: base.id, view: 'body-turnaround' };
    note = '全身三视图，人台版素体：脖子以下换成哑光浅灰色的光滑身体（没有关节、没有细节），脸和发型不变；比例照训练服版素体';
  } else if (op === 'base-body') {
    if (!base) return { error: '还没有素体造型：先点「新建素体造型」' };
    const turn = look && of(look.id, 'body-turnaround');
    if (!turn) missing.push(`「${look?.name || '这个造型'}」的全身三视图（先出三视图）`);
    const r1 = add(turn, '定好的三视图：姿势、头身比照它');
    const r2 = add(face, '正脸：脸照它');
    prompt = `只换${r1 || '图1'}三个视图里的衣服和鞋，人还是同一个角色：脸、发型、发色、皮肤都和${r1 || '图1'}一样，不要变成人偶。`
      + '衣服换成浅灰色的合身基础训练服：短袖圆领上衣和及膝短裤，布料贴合身形、不宽松，能看清肩宽、胸腰臀和腿的线条；鞋换成浅灰色平底鞋。'
      + `姿势、头身比、手脚长度都和${r1 || '图1'}完全一样${r2 ? `，脸照${r2}` : ''}。纯白背景，角色设定参考图。`;
    ratio = ratioOf(turn) || '16:9';
    target = { look: base.id, view: 'body-turnaround' };
    note = `全身三视图，素体（浅灰色合身训练服），照「${look?.name || ''}」的三视图换衣服，看身材比例`;
  } else if (op === 'expression') {
    if (!face) missing.push('定稿的正脸头像');
    add(face, '定稿头像：只改表情，别的照它');
    const preset = EXPRESSIONS.find(e => e[0] === expression);
    const what = preset ? preset[1].replace(/\{who\}/g, who) : `把图1里${who}的表情改成：${clean(expression) || '（写想要的表情）'}`;
    prompt = `只${what}，其他（脸型、发型、角度、光线、画风）全部不变。`;
    ratio = ratioOf(face) || '1:1';
    target = { look: '', view: 'expressions' };
    note = `表情差分：${preset ? preset[0] : clean(expression)}（照定稿头像只改表情）`;
  } else if (op === 'outfit') {
    // 新造型的概念图（见 design-flow.md「设计新造型」第 3 步）：参考图只给脸和素体，不给旧造型的全身图（旧衣服会被带进来）
    // 脸：定稿正脸 → 共用的头部三视图 → 共用的任何一张；身材：素体（训练服版）的三视图，有就带
    const head = face || refs.find(f => !f.look && f._view === 'head-turnaround');
    const faceRef = head || refs.find(f => !f.look);
    if (!head) missing.push(faceRef ? '定稿的正脸头像（先用共用的参考图代替）' : '定稿的正脸头像');
    const suit = base && (refs.find(f => f.look === base.id && !isMannequin(f) && f._view === 'body-turnaround') || refs.find(f => f.look === base.id && !isMannequin(f)));
    const rf = add(faceRef, faceRef?._view === 'head-turnaround' ? '头部三视图：脸、发型照它' : '正脸：脸、发型照它');
    const rb = add(suit, '素体：只管身材比例，不画它的衣服');
    const ins = [...new Set((inspo || []).filter(Boolean))].slice(0, 2).map(rel => { out.push({ file: rel, role: '衣服参考：只学款式', view: null }); return `图${out.length}`; });
    const want = clean(outfit);
    prompt = `画${rf || '参考图'}里的这位角色（${who}）穿一套新衣服，脸、发型照${rf || '参考图'}${rb ? `，身材比例照${rb}（不要画${rb}的衣服）` : ''}。`
      + (clean(card.promptBlock) ? `${clean(card.promptBlock)}。` : '')
      + `衣服：${want || '（还没写）'}${ins.length ? `，款式参考${ins.join('、')}（只学衣服的款式，不照它的人、脸和画风）` : ''}。`
      + '正面全身站姿，从头顶到脚底完整入画，双臂自然下垂、离开身体一点，看得清鞋、下摆和配饰；平视、正交视角。纯白背景，角色设定图，不要文字、道具、背景。';
    ratio = '3:4';
    target = { look: '', view: 'fullbody-front', newLook: true };
    note = `正面全身（新造型）：${want}`;
  } else return { error: '没有这种设定图：' + op };

  // 英文标签的模型：参考图、比例、存到哪照上面的，提示词换成标签；角色的样子写不进去，说一句
  if (style === 'tags-en') {
    const t = tagPrompt(op, { variant, expression });
    const todo = ['角色的样子（发色、发型、眼睛、衣服）还没写成英文标签', t.todo].filter(Boolean).join('；');
    return { refs: out, prompt: t.prompt, ratio, hiRes, target, note, missing, style, promptTodo: todo };
  }
  return { refs: out, prompt, ratio, hiRes, target, note, missing, style: 'multi-ref' };
}
