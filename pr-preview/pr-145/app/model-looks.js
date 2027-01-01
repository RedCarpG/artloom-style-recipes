// ArtLoom 前端 · 3D 模型的部件：照节点名认出妆容、服装、其他部件，开关显示；对比时两边同名的一起开关；单独看时头发、衣服各一个开关。不碰页面和 three.js。
// 名字的约定：makeup_<名字>（makeup_blush）、outfit_<哪一套>_<哪一件>（outfit_default_top），其余的网格都算部件（body、face、hair 有中文名）。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const LOOK_MAKEUP = { eyeliner: '眼线', eyeshadow: '眼影', eyecorner: '眼尾', blush: '腮红', lipstick: '口红' };
const LOOK_PIECES = { top: '上衣', skirt: '裙子', dress: '连衣裙', pants: '裤子', shorts: '短裤', coat: '外套', shoes: '鞋', socks: '袜子', gloves: '手套', hat: '帽子' };
const LOOK_BASE = { body: '身体', face: '脸', hair: '头发' };
const lookWord = (map, k) => Object.hasOwn(map, k) ? map[k] : k;
// 这个名字照约定是哪一层；不照约定是 null
function lookNamed(name) {
  const makeup = /^makeup_(.+)$/.exec(name)?.[1];
  if (makeup) return { kind: 'makeup', set: '', key: makeup, label: lookWord(LOOK_MAKEUP, makeup) };
  const m = /^outfit_([^_]+)(?:_(.+))?$/.exec(name);
  return m ? { kind: 'outfit', set: m[1], key: m[2] || '', label: m[2] ? lookWord(LOOK_PIECES, m[2]) : '整套' } : null;
}
const lookRaw = o => typeof o.userData.name === 'string' && o.userData.name || o.name; // glTF 里原来的名字（three.js 会改写 name：去掉点、重名加序号）
const partKey = name => name.replace(/\.\d+$/, ''); // Blender 加的 .001 不算
const looksShown = p => p.nodes.some(n => n.visible);
const looksShow = (parts, on) => { for (const p of parts) for (const n of p.nodes) n.visible = on; };

// 模型里能开关的：[{ kind: makeup / outfit / other, title, parts: [{ name, label, nodes }] }]，空的组不给
function findLooks(root) {
  const makeup = new Map(), outfits = new Map(), other = [];
  const put = (map, key, name, label, node) => { const p = map.get(key); if (p) p.nodes.push(node); else map.set(key, { name, label, nodes: [node] }); };
  // covered：上面已经有一层管着它，里面的网格不再单独列
  const walk = (o, covered) => {
    if (covered && o.isMesh && !o.userData.name) return; // 一层有几种材质：拆出来的网格没有原名，归上面那一层管
    const name = partKey(lookRaw(o)), hit = lookNamed(name);
    if (hit) {
      const set = outfits.get(hit.set) || new Map();
      if (hit.kind === 'outfit') outfits.set(hit.set, set);
      put(hit.kind === 'makeup' ? makeup : set, hit.key, name, hit.label, o);
    } else if (!covered) {
      const split = o.children.filter(c => c.isMesh && !c.userData.name); // 一个网格有几种材质时，three.js 拆成一组没有原名的网格：算一个部件
      if (o.isMesh || split.length) {
        other.push({ name: lookRaw(o) || '未命名', label: lookWord(LOOK_BASE, name) || '未命名', nodes: [o] });
        for (const c of o.children) if (!split.includes(c)) walk(c, false);
        return;
      }
    }
    for (const c of o.children) walk(c, covered || !!hit);
  };
  walk(root, false);
  const order = Object.keys(LOOK_MAKEUP), rank = k => order.includes(k) ? order.indexOf(k) : order.length;
  return [
    { kind: 'makeup', title: '妆容', parts: [...makeup].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, p]) => p) },
    ...[...outfits].map(([set, parts]) => ({ kind: 'outfit', title: set === 'default' ? '服装' : `服装 · ${set}`, parts: [...parts.values()] })),
    { kind: 'other', title: '部件', parts: other },
  ].filter(g => g.parts.length);
}
// 两边的部件合成一份：同名的是一项，开关一起管；only：只有左边（0）或右边（1）有
function mergeLooks(...sides) {
  const out = new Map();
  sides.forEach((looks, i) => looks.forEach(g => {
    if (!out.has(g.title)) out.set(g.title, { kind: g.kind, title: g.title, parts: new Map() });
    const parts = out.get(g.title).parts;
    for (const p of g.parts) {
      const k = partKey(p.name), was = parts.get(k);
      if (!was) parts.set(k, { name: k, label: p.label, nodes: [...p.nodes], only: i });
      else { was.nodes.push(...p.nodes); if (was.only !== i) was.only = null; }
    }
  }));
  const order = ['makeup', 'outfit', 'other'];
  return [...out.values()].map(g => ({ ...g, parts: [...g.parts.values()] })).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
// 刚换上来的模型照原来的开关。原来没有的那一层：同一类全关着就也关（对着看素颜），不然留着
function followLooks(from, to) {
  const was = new Map(from.flatMap(g => g.parts.map(p => [`${g.kind} ${partKey(p.name)}`, looksShown(p)])));
  for (const g of to) {
    const same = from.filter(l => l.kind === g.kind), any = !same.length || same.some(l => l.parts.some(looksShown));
    for (const p of g.parts) looksShow([p], was.get(`${g.kind} ${partKey(p.name)}`) ?? any);
  }
}

// ---------- 单独看一个模型：头发、衣服各一个开关 ----------
// 不只认上面的约定，也认常见的叫法和材质名：VRoid 导出的衣服和身体是同一个网格，只有材质名（…_CLOTH、…_HAIR）分得开
const LOOK_QUICK = { hair: '头发', cloth: '衣服' };
const LOOK_WORDS = [ // 按顺序认，先对上的算；keep：不是头发也不是衣服（内衣留着；鞋也留着，鞋里多半没有脚；眉毛睫毛的材质常叫 Hair）
  ['keep', /^(shoes?|boots?|underwear|bra|panty|panties|eyebrows?|brows?|eyelash(es)?|lash(es)?|makeup)$/, /鞋|靴|内衣|内裤|眉|睫|妆/],
  ['hair', /^(hairs?|bangs|ponytail|twintails?)$/, /头发|刘海|马尾|发丝|髪/],
  ['cloth', /^(cloth|clothes|clothing|outfits?|costume|tops|bottoms|onepiece|shirts?|tshirt|blouse|sweater|hoodie|vest|skirts?|dress|pants|trousers|jeans|shorts|coat|jacket|socks?|stockings?|gloves?)$/, /衣|裤|裙|袜|外套|手套/],
  ['keep', /^(face|skin|eyes?|mouth|head)$/, /脸|皮肤|眼|嘴/],
];
function lookSort(name) {
  const words = String(name || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return LOOK_WORDS.find(([, en, zh]) => words.some(w => en.test(w)) || zh.test(name || ''))?.[0] || '';
}
// { hair: [网格…], cloth: [网格…] }；没有的、藏了就什么都不剩的不给（整个文件就是一顶头发）
function findQuickLooks(root) {
  const out = { hair: [], cloth: [] };
  let rest = 0;
  const walk = (o, above) => {
    const mats = o.isMesh ? [o.material].flat().map(m => lookSort(m?.name)).find(Boolean) || '' : '', split = o.isMesh && !o.userData.name; // 几种材质拆出来的：先看材质，再看上面那一层
    const own = split ? '' : lookSort(lookRaw(o)), kind = own || mats || above;
    if (o.isMesh) { if (out[kind]) out[kind].push(o); else rest++; }
    for (const c of o.children) walk(c, own || above);
  };
  walk(root, '');
  return Object.fromEntries(Object.entries(out).filter(([, l]) => l.length && rest));
}
