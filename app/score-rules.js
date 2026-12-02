// 设定图（三视图、素体、表情差分）的 AI 打分细则。
// 普通出图的细则还是 app.js 里的 SCORE_RULES，一个字不改；配方用途是设定图时，在它后面接上这里的细则，
// 第 2～4 项（角色还原、画风、提示词）换成「几个视图对不对得上」「左右有没有画反」「设定图本身」这几项。
// 普通 <script>，在 app.js 前面加载；测试用 node:vm 直接跑（tests/score-rules.test.mjs）。
var SheetRules = (() => {
  // 顺序有用：「素体三视图」算素体，「头部三视图」算头部，剩下的「三视图」才算全身三视图
  const KINDS = [
    ['base-body', '素体', /素体|人台|关节人偶|base[ -]?body/i],
    ['head-turnaround', '头部三视图', /(头部|头像)(三视图|转面)|head[ -]?turn-?around/i],
    ['expression', '表情差分', /表情差分|表情表|表情集|expression sheet/i],
    ['turnaround', '三视图', /三视图|转面图|正侧背|turn-?around/i],
    ['sheet', '设定图', /设定图|设定表|character sheet|model sheet/i],
  ];
  const NAMES = Object.fromEntries(KINDS.map(([id, name]) => [id, name]));
  const kindOfText = t => (KINDS.find(([, , re]) => re.test(String(t || ''))) || [])[0] || null;

  // 这个配方（这一版）是不是设定图：看这一版画面要求里的「用途」，没写就看配方的用途；出图本身是「生成三视图」这类操作出的也算
  function kindOf(recipe, version, runs = []) {
    const op = runs.map(x => x && x.op).find(o => o && o in NAMES && o !== 'sheet');
    if (op) return op;
    return kindOfText(version && version.intent && version.intent['用途']) || kindOfText(recipe && recipe.purpose);
  }

  // 按括号外的逗号切开，括号里的「右侧短、左侧垂下」不会被切断
  function clauses(text) {
    const out = [];
    let cur = '', depth = 0;
    for (const ch of String(text || '')) {
      if ('（(【['.includes(ch)) depth++;
      if ('）)】]'.includes(ch)) depth = Math.max(0, depth - 1);
      if (depth === 0 && '，,。；;\n'.includes(ch)) { if (cur.trim()) out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  // 写了左边或右边的（「左右对称」「左右两边」不算）
  const sided = t => /[左右]/.test(String(t).replace(/左右/g, ''));

  // 角色卡里的左右不对称特征：特征（traits）整条拿；当前造型的服装描述按句拆开，只留写了左右的那几句
  function asymTraits(character, look) {
    const out = [], seen = new Set();
    const add = (where, text) => {
      const t = String(text || '').trim().replace(/[。；;]+$/, '');
      const key = t.replace(/[\s（）()，,]/g, '');
      if (!t || seen.has(key) || [...seen].some(k => k.includes(key))) return;
      seen.add(key); out.push({ where, text: t });
    };
    for (const tr of (character && character.traits) || []) if (sided(tr.text)) add(tr.part || '特征', tr.text);
    if (look && look.kind !== 'base') for (const f of [look.outfit, look.promptBlock]) for (const c of clauses(f)) if (sided(c)) add(look.name || '造型', c);
    return out;
  }

  const MIRROR = '左右一律按角色自己的左右（角色卡就是这么写的）。换成画面方向：正面视图里，角色的左边在画面右边；背面视图里，角色的左边在画面左边；脸朝画面左的侧面，看到的是角色的左半边；脸朝画面右的侧面，看到的是角色的右半边；斜侧面按脸朝哪边同样推。';

  const VIEWS = `A. 几个视图对得上（设定图最要紧的一项）：回复里写「视图对照」，下面每项一行，先写每个视图里看到的，再写对不对得上：
   - 头身比：每个视图数一下几头身（头顶到脚底是几个头高），差半个头以上算对不上；头顶、下巴、胸口、腰、膝盖、脚底在几个视图里是不是在同一条水平线上。
   - 发型：多长（到哪）、分缝、刘海和碎发、挑染在哪（背面、侧面看到的颜色要和正面接得上）。
   - 衣服：款式、长短、颜色，不对称的地方（哪边长、哪边短、开衩在哪边）。
   - 配饰：耳饰、项圈、腰带、腿带这些，该看得见的视图里都在；被身体挡住的写「挡住」，不算少。`;
  const HEADS = `A. 几个视图对得上（头部三视图最要紧的一项）：回复里写「视图对照」，下面每项一行，先写每个视图里看到的，再写对不对得上：
   - 大小和高度：几个头一样大，头顶、眼睛、鼻尖、下巴在几个视图里是不是在同一条水平线上；脸型、下巴、鼻子在侧面的轮廓和正面对得上。
   - 发型：多长（到哪）、分缝、刘海和脸前碎发、挑染在哪；背面后脑的头发怎么走（从头顶往下怎么分、哪里扎起来、发尾在哪边）要和正面、侧面接得上。
   - 发饰、耳饰：戴在哪边、什么样，该看得见的视图里都在；被头发挡住的写「挡住」，不算少。`;
  const FACES = `A. 几格对得上（表情差分最要紧的一项）：回复里写「各格对照」：脸型、发型、发色、瞳色、配饰在每一格都一样，每格只改了表情（眉毛、眼睛、嘴），没有变成另一个人；头的大小、角度、位置几格之间差不多。`;
  const OWN = {
    'head-turnaround': 'C. 头部三视图本身：正面、四分之三侧、侧面、背面都有（提示词写了要几个视图就按提示词）；只画头和肩，没有身体和手；几个视图是同一个平静表情，没有表情变化；平视、没有透视变形，侧面是整个头转过去、不是扭脖子；背景干净，没有多余的文字、道具。',
    turnaround: 'C. 三视图本身：正面、侧面、背面都有（提示词写了要几个视图就按提示词）；几个视图是同一个站姿（站直，手放两边或 A 字），平视、没有透视变形；背景干净，没有多余的文字、道具、别的人。',
    // 实测：写「美术人台、关节人偶」整个人变成人偶（没脸、关节分节）；写「基础训练服」没写合身就是宽松 T 恤大短裤，看不出身材。
    // 素体要的是她本人的身材，所以标准改成：人还是她，只穿浅灰色合身的基础训练服
    'base-body': 'C. 素体本身：人还是她（脸、发型、发色、肤色照角色卡），身上只穿浅灰色、合身的基础训练服（短袖圆领上衣、短裤）和浅灰色平底鞋，看得清肩宽、胸腰臀和腿的线条；这个造型的衣服、配饰都去掉了；姿势、头身比、手脚长度和原来的三视图一样（换成平底鞋人矮一点是对的）。整个人画成人偶（没有脸、关节一节一节的），衣服宽松遮住了身体线条，或者还穿着这个造型的衣服，都不合格。',
    expression: 'C. 表情本身：每格的表情和提示词要的一样（写了闭眼就是闭眼，写了张嘴就是张嘴），表情自然、脸没有扭曲；格子排得整齐，没有多余的文字。',
    sheet: 'C. 设定图本身：版面整齐，几个视图、局部特写都看得清；背景干净，没有多余的文字、道具、别的人。',
  };
  const CAPS = {
    turnaround: ['几个视图对不上：发型、衣服、配饰有一处明显不一样，或者头身比差半个头以上 → 总分最多 6；两处以上 → 最多 4', '少了一个视图 → 总分最多 5'],
    'head-turnaround': ['几个视图对不上：发型、挑染、发饰、耳饰有一处明显不一样，或者几个头大小差很多 → 总分最多 6；两处以上 → 最多 4', '少了一个视图 → 总分最多 5', '几个视图的表情不一样 → 总分最多 7'],
    'base-body': ['画成了人偶、衣服宽松看不清身材，或者还穿着造型的衣服（见 C）→ 总分最多 3', '几个视图对不上：发型或体型有一处明显不一样，或者头身比差半个头以上 → 总分最多 6；两处以上 → 最多 4', '少了一个视图 → 总分最多 5'],
    expression: ['几格之间脸型、发型、配饰有一处明显不一样 → 总分最多 6；两处以上 → 最多 4', '少了提示词要的表情 → 总分最多 5'],
    sheet: ['几个视图对不上：发型、衣服、配饰有一处明显不一样，或者头身比差半个头以上 → 总分最多 6；两处以上 → 最多 4'],
  };

  // 接在 SCORE_RULES 后面的那段话
  function rulesText(kind, character, look) {
    if (!NAMES[kind]) return '';
    const name = NAMES[kind];
    const traits = asymTraits(character, look);
    const list = traits.length
      ? `角色卡里写了左右的特征：\n${traits.map(t => `   - ${t.where}：${t.text}`).join('\n')}\n   回复里写「左右核对」：每个特征、每个视图一行，写应该在画面左边还是右边、实际画在哪边、对不对；被挡住或者那个视图本来看不到的写「看不到」。`
      : '角色卡里没写左右不对称的特征。图里看得出只在一边的东西（饰品、长短边、绷带），几个视图要在角色的同一边。';
    return `这一版是${name}（设定图），按设定图的细则打：上面第 1 条（人体结构和封顶）、第 5 条（改过的图）照旧；第 2～4 项和「2～4 项整体给分」那句不用，换成下面几项。
${kind === 'expression' ? FACES : kind === 'head-turnaround' ? HEADS : VIEWS}
B. 左右没画反：${MIRROR}
   ${list}
${OWN[kind]}
D. 角色和画风：发色、瞳色、服装配饰是角色卡当前造型${kind === 'base-body' ? '（素体不看衣服）' : kind === 'head-turnaround' ? '（只画到肩，衣服只看领口）' : ''}；画风按提示词和风格卡，线条和颜色要看得清结构，光影别把衣服的结构盖掉。
封顶（和第 1 条一样，取最低的那个）：
   - 左右不对称的特征有一个视图画反了 → 总分最多 6
${CAPS[kind].map(c => `   - ${c}`).join('\n')}
在封顶以内，A～D 整体给分：都好 9～10；有一项明显偏 7～8；两项以上偏 5～6；不像${name} 4 以下。
改完列的表里，「结构」后面加「视图」「左右」两栏，只写「对得上」「有问题」之一，具体问题写进「理由」。`;
  }

  return { KINDS: KINDS.map(([id, name]) => ({ id, name })), NAMES, kindOf, kindOfText, asymTraits, clauses, rulesText };
})();

// 转换配方（kind: "convert"）的 AI 打分细则：每张看「原图 → 结果」一对，评的是这套做法转得好不好。
// 有 AI 改图那一步就加「转得对不对」里画风那条；有转像素那一步就加「像素规格」。页面拼进打分的话里（convert.js 的 convertScoreAsk）
var ConvertRules = (() => {
  function rulesText(steps) {
    const ai = (steps || []).find(s => s && s.type === 'ai'), px = (steps || []).find(s => s && s.type === 'pixel');
    const lines = ['转换配方的评分细则（每张看「原图 → 结果」这一对，0～10 分，只打整数）：',
      '1. 原图保住没有（最重要）：人物是不是还是原图那个人（脸型、发型发色、瞳色、服装和配色、标志性的配饰）、姿势和构图、主要配色。少了、换了、多出原图没有的东西（多一个人、多一只手、多出道具），按程度扣。人物结构崩了（多指、少指、五官错位）总分最多 5。像素画这类本来就会简化的（小眼睛变成一两格、细节合并）不算丢，只看认不认得出、该有的特征在不在。'];
    lines.push(`2. 转得对不对：${ai ? 'AI 改图那一步要的画风到了没有（对照提示词，有风格卡就对照风格卡）；不该改的地方有没有被改。' : ''}${px ? '最后是不是一张能直接用的像素画（看下一条）。' : '结果是不是做法想要的样子。'}`);
    if ((steps || []).some(s => s && s.type === 'cut-bg')) lines.push('去背景：背景干净透明，没留一圈杂边，也没把人物身上和背景接近的颜色挖掉。');
    if (px) lines.push(`3. 像素规格：格子整齐（一格一色、格子一样大，没有半格、糊边、渐变和半透明边），不超过 ${px.colors} 种颜色、没有近似色杂点和孤立的杂点，描边连续、该有的没断${px.cutBg ? '，背景干净透明、没把人物身上和背景接近的颜色挖掉' : ''}。格子乱（大小不一、看不出格子）总分最多 6。`);
    lines.push('给分：几项都好 9～10；有一项明显差 7～8；两项以上差 5～6；原图认不出来了 4 以下。');
    lines.push(ai ? '附的图：每张出图依次是「原图」「AI 那一步出的中间图」「结果」（结果没出来的没有）。中间图只用来分清是 AI 改坏的还是后面的步骤转坏的，写进「不好」时说清是哪一步，不单独打分。'
      : '附的图：每张出图依次是「原图」「结果」。');
    return lines.join('\n');
  }
  return { rulesText };
})();
