// 角色的色板（character.json 的 palette）：[{ name, hex, from?, note?, look? }]
// 和 refs 一样是角色顶层的一个列表：不写 look 的是共用的（发色、瞳色、肤色、唇色），写了 look 的是那个造型的（衣服、配饰）。
// 页面上改（routes.mjs 的 PUT /api/characters/:id/palette），「问 AI」看图取色时直接写 character.json（写法见 recipes skill 的 references/schema.md）。
// 读的时候不校验（AI 手写坏了也照样能打开角色页，页面只画 hex 对的）；页面写回来时整份校验，有一条不对就整份不存。

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

// "#ABC" / "abc" / "#aabbcc" → "#aabbcc"；不是色号 → null
export function normHex(v) {
  const m = HEX.exec(String(v ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1];
  return '#' + h.toLowerCase();
}

// 整份校验、整理：坏了抛错（说第几条哪里不对），好的返回整理过的列表
export function normPalette(list, looks = []) {
  if (!Array.isArray(list)) throw new Error('色板要是一个列表');
  if (list.length > 60) throw new Error('色板最多 60 个颜色');
  const lookIds = new Set(looks.map(l => l.id));
  return list.map((e, i) => {
    const at = `第 ${i + 1} 个颜色`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error(`${at}写法不对`);
    const name = String(e.name ?? '').trim();
    if (!name) throw new Error(`${at}没有名字`);
    if (name.length > 40) throw new Error(`${at}的名字太长（最多 40 个字）`);
    const hex = normHex(e.hex);
    if (!hex) throw new Error(`${at}（${name}）的色号不对：要写成 #c8ccd6 这样`);
    const out = { name, hex };
    const look = String(e.look ?? '').trim();
    if (look) { if (!lookIds.has(look)) throw new Error(`${at}（${name}）的造型不存在：${look}`); out.look = look; }
    for (const k of ['from', 'note']) {
      const v = String(e[k] ?? '').trim();
      if (v) { if (v.length > 300) throw new Error(`${at}（${name}）的 ${k} 太长`); out[k] = v; }
    }
    return out;
  });
}
