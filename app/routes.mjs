// 大部分接口（路由表，key 是「方法 路径」）（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { showInFolder } from './open-file.mjs';
import { normPixel } from './pixel.mjs';
import { today } from './convert.mjs';
import { normPalette } from './palette.mjs';
import { writeFolder } from './lora.mjs';
import { listTools } from './tools.mjs';
import { IMPORT_MAX, cleanStale, createTask, markOpened, finishImport, importTemp, listTasks, readTask, resolveSite, setImportInfo, setTaskStatus } from './draft-tasks.mjs';
import { findDownloads, importDownload } from './downloads.mjs';
import { APP_DIR, DATA, IMAGE_EXT, inside, readJson, updateSettings, writeJsonAtomic } from './paths.mjs';
import { FOLDER, KINDS, addCardRef, sameCardImage, autoLooks, builtinStylePath, cardPath, copyBuiltinStyle, linkOf, listCards, listKind, pickFolder, resolveData, safeName, setFav, syncRecipeNames, uniqueLookId } from './cards.mjs';
import { VIEW_IDS, applyRefMap, applyRenames, charSlug, lookFolder, lookSlug, moveRefFile, renamePlan, slugOf, tidyCards } from './charfiles.mjs';
import { addDraftRuns, addRecipeRun, cleanDraw, clampScore, drawAfterBest, drawFromRun, howProfiles, library, moveInto, recipePath, runFolder, setRunPick } from './recipes.mjs';
import { copyToWallpapers, wallpaperInfo, wallpaperSource, wallpaperTool } from './wallpaper.mjs';
import { body, moveToBin, rememberUndo, undoLog } from './http.mjs';
import { QUICK_DIR } from './draw-jobs.mjs';
import { readLog } from './model-fit.mjs';
import { spendByMonth } from './spend.mjs';
import { deleteDrafts, draftFile, listDrafts, migrateQuick, noteSaved, quickLeft, savePoster, setDiscarded, setDraftCharacters, setSource, splitGroup } from './drafts.mjs';
import { dropCardModel, restoreCardModel, saveCardModel } from './card-models.mjs';
import { credits, jimengAuth, startJimengLogin } from './jimeng.mjs';
import { openWindow, siteWins } from './app-window.mjs';
import { listPages, webPageRoutes } from './web-pages.mjs';
import { services, setMenuSite } from './services.mjs';
import { loraFiles, loraFor, splitPlan, splitRecipe } from './lora-split.mjs';

export const routes = {
  'GET /api/library': () => library(),

  // 存一张新的出图：{ version, score, notes, filename, dataBase64 }
  'POST /api/recipes/:id/runs': async (req, { id }) => {
    const b = await body(req);
    return addRecipeRun(id, { ...b, data: Buffer.from(b.dataBase64 || '', 'base64') });
  },
  // 草稿（出图命令出的图，drafts/…）收进这一版的出图记录：{ files: [相对数据文件夹的路径 drafts/…], version, variant?, model?, how? }
  // how：配方页出图条出的图，出图当时的模型、参数（recipes.mjs 的 cleanHow）
  // 「作品」页的「收进配方」调这个（recipes.mjs 的 addDraftRuns）；配方页、对话里用在线模型出的，出完由后台自己记（POST /api/draw 的 save）
  'POST /api/recipes/:id/runs/from-drafts': async (req, { id }) => addDraftRuns(id, await body(req)),

  // ---- 作品页 ----
  // 所有草稿按来源分组；oldQuick：tmp/quick 里还有几张以前的图没搬进草稿
  // tasks：待在网站完成的任务（draft-tasks.mjs）
  'GET /api/drafts': () => ({ ...listDrafts(DATA), tasks: listTasks(DATA), oldQuick: quickLeft(QUICK_DIR) }),
  // 导入一个图片或视频：请求体就是文件本身（视频可能上百 MB，边收边写硬盘，不走 JSON）。?name=原文件名&task=任务 id
  'POST /api/drafts/import': async (req, p, url) => {
    const q = url.searchParams;
    if (q.get('task')) readTask(DATA, q.get('task')); // 没有这个任务就先说，不等传完
    cleanStale(DATA);
    const tmp = importTemp(DATA);
    try {
      let n = 0;
      await pipeline(req, new Transform({ transform(c, _, cb) { n += c.length; cb(n > IMPORT_MAX ? new Error('文件太大，最多 2 GB') : null, c); } }), fs.createWriteStream(tmp));
      return await finishImport(DATA, tmp, { name: q.get('name') || '', task: q.get('task') || '' });
    } finally { fs.rmSync(tmp, { force: true }); }
  },
  // 3D 模型的预览图：页面打开预览时截的 PNG（请求体就是图），?file=drafts/…；已经有了不换
  'POST /api/drafts/poster': async (req, p, url) => {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 8 << 20) throw new Error('预览图太大'); parts.push(c); }
    return savePoster(DATA, url.searchParams.get('file') || '', Buffer.concat(parts));
  },
  // 写导入的平台和提示词（一个或一批）：{ files, site, prompt }；没写的项不动
  'POST /api/drafts/info': async req => {
    const b = await body(req);
    return setImportInfo(DATA, Array.isArray(b.files) ? b.files.map(String) : [], { ...(b.prompt !== undefined ? { prompt: b.prompt } : {}), ...(b.site !== undefined ? { site: resolveSite(DATA, b.site, listPages()) } : {}) });
  },
  // 建一个待在网站完成的任务：{ site（工具 id、page:<网页 id>，或平台名字）, kind: 'image' | 'video' | '3d', prompt, ratio?, characters? }
  'POST /api/drafts/tasks': async req => { const b = await body(req); 
    // 参考图只认数据文件夹里的图片（相对路径）
    const refs = (Array.isArray(b.refs) ? b.refs : []).map(r => { const f = resolveData(String(r)); if (!f || !fs.existsSync(f) || !IMAGE_EXT.has(path.extname(f).toLowerCase())) throw new Error('找不到参考图：' + r); return f; });
    return createTask(DATA, { ...b, refs, from: 'ArtLoom', site: resolveSite(DATA, b.site, listPages()) }); },
  // 改任务的状态：{ status: 'open' | 'done' | 'cancelled' }；打开了网站：{ opened: true }
  'POST /api/drafts/tasks/:id': async (req, { id }) => { const b = await body(req); return b.opened ? markOpened(DATA, id) : setTaskStatus(DATA, id, b.status); },
  // 「下载」文件夹里可能是成品的新文件：{ found: { 任务 id: [{ name, size, at }] } }；导入一个：{ task, name }（app/downloads.mjs）
  'GET /api/drafts/downloads': async () => ({ found: await findDownloads(DATA) }),
  'POST /api/drafts/downloads': async req => { const b = await body(req); return importDownload(DATA, String(b.task || ''), String(b.name || '')); },
  // 改来源：{ folder, name?（显示名，空 = 用文件夹名）, into?（并进哪个来源，空 = 拆出来）}；写进 drafts/sources.json（进 git）
  'POST /api/drafts/source': async req => { const b = await body(req); return setSource(DATA, b.folder, { name: b.name, into: b.into }); },
  // 拆开一组：{ group }，并进来的来源各自回到自己一组
  'POST /api/drafts/split': async req => { const b = await body(req); return splitGroup(DATA, String(b.group || '')); },
  // 改草稿画的是谁（一张或一批）：{ files: [drafts/…], characters: [角色 id] }（空 = 谁都不是）；角色页的「草稿」照它列
  'POST /api/drafts/characters': async req => { const b = await body(req); return setDraftCharacters(DATA, Array.isArray(b.files) ? b.files.map(String) : [], b.characters); },
  // 弃用、恢复：{ files: [drafts/…], on, reason? }；只记在草稿的 .json 里，文件不动
  'POST /api/drafts/discard': async req => { const b = await body(req); return setDiscarded(DATA, Array.isArray(b.files) ? b.files.map(String) : [], { on: b.on !== false, reason: b.reason }); },
  // 删草稿：{ files: [drafts/…] }，挪进那个来源的 _deleted，能撤销
  'POST /api/drafts/delete': async req => {
    const b = await body(req);
    const files = Array.isArray(b.files) ? b.files.map(String) : [];
    if (!files.length) throw new Error('没有要删的作品');
    const moved = deleteDrafts(DATA, files);
    return { ok: true, undo: rememberUndo({ type: 'drafts', moved }) };
  },
  // 把以前 tmp/quick 里的图搬进草稿（一次性，反复点也不会搬两份）
  'POST /api/drafts/migrate': () => migrateQuick(QUICK_DIR, DATA),
  // 即梦登没登录（ArtLoom 这边的 CLI 看到的）；正在等浏览器里确认时带上授权链接
  'GET /api/jimeng/auth': (req, p, url) => jimengAuth(url.searchParams.has('fresh')),
  // 在线工具还剩多少积分：?tool=jimeng 只问一个，?fresh=1 等这次查完（不然先给上次的）
  'GET /api/credits': async (req, p, url) => ({ tools: await credits(url.searchParams.get('tool'), url.searchParams.has('fresh')) }),
  // 花费记录：本机出图记录按月、按服务加起来
  'GET /api/spend': () => ({ months: spendByMonth(readLog(DATA)) }),
  // 登录即梦：在默认浏览器打开授权页，后台等用户确认；页面接着轮询 GET /api/jimeng/auth
  'POST /api/jimeng/login': () => startJimengLogin(),

  // 配方在列表页的封面：{ run }（出图记录的 id，文件挪了也不会断）；留空就用最高分那张
  'PATCH /api/recipes/:id/cover': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    if (b.run && !r.runs?.some(x => x.id === b.run)) throw new Error('找不到这条出图记录');
    if (b.run) r.cover = String(b.run); else delete r.cover;
    writeJsonAtomic(p, r);
    return { cover: r.cover || null };
  },

  // 改打分、问题、用的哪个动作或模型：{ score?, aiScore?, pick?, notes?, aiNotes?, variant?, model? }
  // pick：挑图（best 最好 / ok 一般 / drop 不要 / null 去掉）；这一批第一次挑时，同一批没挑过的一起记成 ok（recipes.mjs 的 setRunPick）（notes 是自己写的评价，aiNotes 是 AI 写的）（model 留空 = 跟这一版设置里的模型）（score 是自己打的，aiScore 是 AI 打的）
  'PATCH /api/recipes/:id/runs/:run': async (req, { id, run }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const x = r.runs?.find(z => z.id === run);
    if (!x) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
    if ('score' in b) x.score = clampScore(b.score);
    if ('aiScore' in b) { const v = clampScore(b.aiScore); if (v == null) delete x.aiScore; else x.aiScore = v; }
    // 挑了「最好」：这一版还没有默认出法就记成它那组（_draw.set，能撤销）；已经有了、这张是另一组就告诉页面（_draw.other，给按钮）
    let draw = null;
    if ('pick' in b) { setRunPick(r, x, b.pick); if (x.pick === 'best') draw = drawAfterBest(r, x, howProfiles()); }
    if ('notes' in b) x.notes = String(b.notes);
    if ('aiNotes' in b) { if (b.aiNotes) x.aiNotes = String(b.aiNotes); else delete x.aiNotes; }
    if ('model' in b) { if (b.model) x.model = String(b.model); else delete x.model; }
    if ('variant' in b) {
      if (b.variant) x.variant = String(b.variant); else delete x.variant;
      // 文件跟着挪到那个动作的文件夹（所在文件夹决定动作）
      const folder = runFolder(x.version, x.variant);
      if (path.posix.dirname(x.file) !== folder && inside(path.dirname(p), x.file) && fs.existsSync(path.join(path.dirname(p), x.file))) x.file = moveInto(path.dirname(p), x.file, folder);
    }
    writeJsonAtomic(p, r);
    if (draw?.set) draw.undo = rememberUndo({ type: 'draw', p, version: x.version, prev: null });
    return draw ? { ...x, _draw: draw } : x;
  },

  // 这一版的默认出法（v.draw，chat-first ③）：{ from: 出图 id }（照那张图那组记）、{ draw: {…} }（直接写）或 { draw: null }（去掉）。
  // 回 { draw, undo }；撤销还原成改之前的
  'PUT /api/recipes/:id/versions/:vid/draw': async (req, { id, vid }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const v = r.versions?.find(z => z.id === vid);
    if (!v) throw Object.assign(new Error('找不到这一版'), { code: 404 });
    if (Array.isArray(v.steps)) throw new Error('转换配方照这一版写的步骤出，不记默认出法');
    let d = null;
    if (b.from) {
      const x = r.runs?.find(z => z.id === b.from);
      if (!x || x.version !== vid) throw new Error('这张图不是这一版出的');
      d = drawFromRun(r, x, howProfiles());
      if (!d) throw new Error('认不出这张图是哪个模型出的，记不了');
    } else if (b.draw != null) {
      d = cleanDraw(b.draw);
      if (!d) throw new Error('默认出法要写模型（model）');
    }
    const prev = v.draw || null;
    if (d) v.draw = d; else delete v.draw;
    writeJsonAtomic(p, r);
    return { draw: v.draw || null, undo: rememberUndo({ type: 'draw', p, version: vid, prev }) };
  },

  // 删出图记录（图片移到 outputs/_deleted，不直接删）；回一个 undo，页面上点「撤销」时交回来
  'DELETE /api/recipes/:id/runs/:run': async (req, { id, run }) => {
    const p = recipePath(id);
    const r = readJson(p);
    const i = r.runs?.findIndex(z => z.id === run) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这条出图记录'), { code: 404 });
    const [x] = r.runs.splice(i, 1);
    const moved = moveToBin(path.dirname(p), x.file, 'outputs');
    writeJsonAtomic(p, r);
    return { ok: true, undo: rememberUndo({ type: 'run', p, entry: x, index: i, moved }) };
  },
  // 撤销刚才的删除：图片挪回原处，记录插回原来的位置
  'POST /api/undo': async req => {
    const { token } = await body(req);
    const u = undoLog.get(String(token || ''));
    if (!u) throw new Error('太久了，撤销不了（或者 ArtLoom 重启过）。图片还在 _deleted 文件夹里，可以手动挪回去');
    if (u.type === 'model') { restoreCardModel(u); undoLog.delete(String(token)); return { ok: true }; }
    if (u.type === 'drafts') { // 草稿：只挪回文件，没有 JSON 记录要改
      if (u.moved.some(m => fs.existsSync(m.from))) throw new Error('原来的位置已经有同名的图了，撤销不了');
      for (const m of u.moved) fs.renameSync(m.to, m.from);
      undoLog.delete(String(token));
      return { ok: true };
    }
    if (u.moved && fs.existsSync(u.moved.from)) throw new Error('原来的位置已经有同名的图了，撤销不了');
    const c = readJson(u.p);
    if (u.type === 'draw') { // 默认出法：还原成改之前的（之前没有就去掉）
      const v = c.versions?.find(z => z.id === u.version);
      if (!v) throw new Error('此版本已不存在，无法撤销');
      if (u.prev) v.draw = u.prev; else delete v.draw;
    } else if (u.type === 'run') {
      c.runs ||= [];
      if (c.runs.some(z => z.file === u.entry.file)) throw new Error('这张图已重新写入出图记录');
      const x = { ...u.entry };
      if (c.runs.some(z => z.id === x.id)) x.id = 'r' + (1 + c.runs.reduce((m, z) => Math.max(m, Number(String(z.id).replace(/\D/g, '')) || 0), 0));
      c.runs.splice(Math.min(u.index, c.runs.length), 0, x);
    } else {
      c.refs ||= [];
      if (c.refs.some(z => z.file === u.entry.file)) throw new Error('这张参考图已经又加回来了');
      c.refs.splice(Math.min(u.index, c.refs.length), 0, u.entry);
      if (u.analyzed && c.analyzedRefs && !c.analyzedRefs.includes(u.entry.file)) c.analyzedRefs.push(u.entry.file);
    }
    if (u.moved) fs.renameSync(u.moved.to, u.moved.from);
    writeJsonAtomic(u.p, c);
    undoLog.delete(String(token));
    return { ok: true };
  },

  // 改角色/风格卡：{ name?, refFolder? }。refFolder 传空字符串就是取消关联
  'PATCH /api/:kind/:id': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    if ('name' in b) {
      const name = String(b.name || '').trim();
      if (!name) throw new Error('名字不能是空的');
      c.name = name;
    }
    // 名字下面那行小字：角色是 alias，风格是 summary；留空就去掉
    // 英文名（文件名用）：只留小写字母、数字、连字符
    if ('slug' in b) { const s = slugOf(b.slug); if (s) c.slug = s; else delete c.slug; }
    // 列表页的封面：参考图的路径（和 refs[].file 一样写法，关联文件夹里的写 @folder/...）；留空就用第一张
    if ('cover' in b) { if (b.cover) c.cover = String(b.cover); else delete c.cover; }
    // 像素画要求（只有风格卡有）：{ size, colors, outline }；传 null 就不再是像素画风格
    if ('pixel' in b && kind === 'styles') { const px = normPixel(b.pixel); if (px) c.pixel = px; else delete c.pixel; }
    for (const k of ['alias', 'summary']) if (k in b) {
      const v = String(b[k] || '').trim();
      if (v) c[k] = v; else delete c[k];
    }
    if ('refFolder' in b) {
      c.analyzedRefs ??= (c.refs || []).map(r => r.file);
      const dir = String(b.refFolder || '').trim().replace(/^"(.*)"$/, '$1');
      if (!dir) { delete c.refFolder; }
      else {
        const abs = path.resolve(dir);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
        c.refFolder = abs;
        if (kind === 'characters') autoLooks(c);
      }
    }
    writeJsonAtomic(p, c);
    if ('name' in b) syncRecipeNames();
    return c;
  },

  // 新建一张空卡片：{ name, alias?（角色）, summary?（风格）, slug? }。建好文件夹和 refs/，特征、要点留给 AI 看图后写
  'POST /api/cards/:kind': async (req, { kind }) => {
    if (!KINDS[kind]) throw Object.assign(new Error('没有这种卡片：' + kind), { code: 404 });
    const b = await body(req);
    const name = String(b.name || '').trim();
    if (!name) throw new Error('名字不能是空的');
    const all = listCards(kind);
    if (all.some(x => x.name === name)) throw new Error(`已经有叫「${name}」的${kind === 'characters' ? '角色' : '风格'}了`);
    // 文件夹名：写了英文名就用英文名，没写就用名字本身；重名加 -2、-3
    const slug = slugOf(b.slug);
    const base = slug || safeName(name).replace(/\s+/g, '-');
    let id = base;
    // 风格不和内置风格同 id：同 id 会盖过内置的
    for (let k = 2; fs.existsSync(path.join(DATA, kind, id)) || (kind === 'styles' && builtinStylePath(id)); k++) id = `${base}-${k}`;
    const dir = path.join(DATA, kind, id);
    fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
    const sub = String((kind === 'characters' ? b.alias : b.summary) || '').trim();
    const c = kind === 'characters'
      ? { id, name, ...(sub ? { alias: sub } : {}), ...(slug ? { slug } : {}), refs: [], analyzedRefs: [], traits: [], ownStyle: '', pitfalls: [], promptBlock: '', looks: [] }
      : { id, name, ...(sub ? { summary: sub } : {}), ...(b.pixel ? { pixel: normPixel(b.pixel) } : {}), refs: [], analyzedRefs: [], aspects: [], avoid: [] };
    writeJsonAtomic(path.join(dir, KINDS[kind]), c);
    return c;
  },

  // 内置风格复制一份到数据文件夹的 styles/<id>/（id 不变），以后用这份、能改
  'POST /api/styles/:id/copy': async (req, { id }) => copyBuiltinStyle(id),

  // 上传一张参考图到 refs/：{ filename, dataBase64, note }
  'POST /api/:kind/:id/refs': async (req, { kind, id }) => {
    const b = await body(req);
    return addCardRef(kind, id, { ...b, data: Buffer.from(b.dataBase64 || '', 'base64') });
  },


  // 改参考图说明：{ file, note }。关联文件夹里的图，说明存在 refFolderNotes
  'PATCH /api/:kind/:id/refs': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    const note = String(b.note || '');
    if (String(b.file).startsWith(FOLDER)) {
      const n = String(b.file).slice(FOLDER.length);
      c.refFolderNotes ||= {};
      if (note) c.refFolderNotes[n] = note; else delete c.refFolderNotes[n];
    } else {
      const r = c.refs?.find(x => x.file === b.file);
      if (!r) throw Object.assign(new Error('找不到这张参考图'), { code: 404 });
      r.note = note;
      // 图类（整理文件名用）：词表里的值，空字符串表示按文件名自动认
      if ('view' in b) { if (VIEW_IDS.has(b.view)) r.view = b.view; else if (!b.view) delete r.view; else throw new Error('没有这种图类：' + b.view); }
      // 换造型 = 把文件挪进那个造型的文件夹（配方里的路径跟着改）
      if ('look' in b && kind === 'characters' && (b.look || '') !== (r.look || '')) {
        const l = b.look ? (c.looks || []).find(x => x.id === b.look) : null;
        if (b.look && !l) throw new Error('没有这个造型');
        const nf = moveRefFile(path.dirname(p), r.file, l ? lookFolder(l) : '');
        applyRefMap('characters', id, c, { [r.file]: nf });
        if (l) r.look = l.id; else delete r.look;
      }
    }
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 3D 定稿存进角色：{ file（作品，drafts/…）, name?, note? }；移出：?file=models/…，能撤销（card-models.mjs）
  'POST /api/characters/:id/models': async (req, { id }) => { const b = await body(req), f = String(b.file || ''); if (path.isAbsolute(f)) throw new Error('只能存作品里的 3D 模型'); return saveCardModel(DATA, id, f, { name: String(b.name || ''), note: String(b.note || '') }); },
  'DELETE /api/characters/:id/models': (req, { id }, url) => ({ ok: true, undo: rememberUndo({ type: 'model', ...dropCardModel(DATA, id, url.searchParams.get('file') || '') }) }),

  // 删上传的参考图（移到 refs/_deleted）。配方还在用的不让删；关联文件夹里的图不在这里删
  'DELETE /api/:kind/:id/refs': async (req, { kind, id }, url) => {
    const file = url.searchParams.get('file') || '';
    const p = cardPath(kind, id);
    const c = readJson(p);
    if (file.startsWith(FOLDER)) throw new Error('这张图在关联的文件夹里，要删请直接去文件夹里删');
    const i = c.refs?.findIndex(x => x.file === file) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这张参考图'), { code: 404 });
    const rel = `${kind}/${id}/${file}`;
    const users = listKind('recipes', 'recipe.json')
      .filter(r => (r.versions || []).some(v => (v.uploads || []).some(u => u.file === rel))).map(r => r.name || r.id);
    if (users.length) throw new Error('这些配方还在用这张图，先别删：' + users.join('、'));
    const [entry] = c.refs.splice(i, 1);
    const analyzed = !!c.analyzedRefs?.includes(file);
    if (c.analyzedRefs) c.analyzedRefs = c.analyzedRefs.filter(f => f !== file);
    const moved = moveToBin(path.dirname(p), file, 'refs');
    writeJsonAtomic(p, c);
    return { ok: true, undo: rememberUndo({ type: 'ref', p, entry, index: i, analyzed, moved }) };
  },

  // 把参考图标成“分析过了”：{ files: [...] }。平时由 Claude 分析完写进 analyzedRefs，这里给“不用分析”用
  'POST /api/:kind/:id/analyzed': async (req, { kind, id }) => {
    const b = await body(req);
    const p = cardPath(kind, id);
    const c = readJson(p);
    c.analyzedRefs ??= (c.refs || []).map(r => r.file);
    for (const f of b.files || []) if (typeof f === 'string' && !c.analyzedRefs.includes(f)) c.analyzedRefs.push(f);
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 色板（只有角色有，app/palette.mjs）：GET 原样读；PUT { palette: [...] } 整份换掉，有一条不对就整份不存（报第几条哪里不对）
  'GET /api/characters/:id/palette': (req, { id }) => ({ palette: readJson(cardPath('characters', id)).palette || [] }),
  'PUT /api/characters/:id/palette': async (req, { id }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const palette = normPalette(b.palette, c.looks || []);
    if (palette.length) c.palette = palette; else delete c.palette;
    writeJsonAtomic(p, c);
    return { palette };
  },

  // 造型（只有角色有）：{ name, kind: 'outfit'|'base', slug?, folder? }，见下面的 newLook
  'POST /api/characters/:id/looks': async (req, { id }) => newLook(id, await body(req)),
  // 新造型：出好的草稿里挑几张，建造型、存成它的正面全身。{ name, outfit（服装描述）, files: [草稿路径], note? } → { look, refs }
  // 先查完草稿再建造型：草稿不对、全都已经存过（内容一样的图角色里已经有了）就什么都不建；存过的那几张跳过，skipped 里说是哪张
  'POST /api/characters/:id/looks/from-drafts': async (req, { id }) => {
    const b = await body(req);
    const files = [...new Set((Array.isArray(b.files) ? b.files : []).map(String))];
    if (!files.length) throw new Error('请先选择一张已完成的图');
    const abs = files.map(rel => { const f = draftFile(DATA, rel); if (!f || !fs.existsSync(f)) throw new Error('找不到这张作品：' + rel); return f; });
    const skipped = [], fresh = abs.filter(f => { const same = sameCardImage('characters', id, fs.readFileSync(f)); if (same) skipped.push(same); return !same; });
    if (!fresh.length) throw new Error('这几张图角色里已经有了：' + skipped.map(s => s.split('/').pop()).join('、'));
    const look = newLook(id, { name: b.name, kind: 'outfit', outfit: b.outfit });
    const refs = fresh.map(f => {
      const r = addCardRef('characters', id, { filename: path.basename(f), data: fs.readFileSync(f), note: String(b.note || ''), look: look.id, view: 'fullbody-front', analyzed: true });
      noteSaved(f, `characters/${id}/${r.file}`);
      return r;
    });
    return { look, refs, skipped };
  },

  // 改造型：{ name?, kind?, folder? }（folder 传空字符串就是不对应文件夹）
  'PATCH /api/characters/:id/looks/:look': async (req, { id, look }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const l = c.looks?.find(x => x.id === look);
    if (!l) throw Object.assign(new Error('找不到这个造型'), { code: 404 });
    if ('name' in b) { const n = String(b.name || '').trim(); if (!n) throw new Error('造型要有个名字'); l.name = n; }
    if ('kind' in b) l.kind = b.kind === 'base' ? 'base' : 'outfit';
    if ('slug' in b) { const s = slugOf(b.slug); if (s) l.slug = s; else delete l.slug; }
    // 对应关联文件夹里的哪个子文件夹（空字符串 = 不对应）
    if ('linkFolder' in b) {
      const lf = String(b.linkFolder || '');
      if (lf) for (const o of c.looks) if (o !== l && linkOf(o) === lf) o.linkFolder = '';
      l.linkFolder = lf;
      if (lf) { c.ignoreFolders = (c.ignoreFolders || []).filter(f => f !== lf); if (!c.ignoreFolders.length) delete c.ignoreFolders; }
    }
    // 换文件夹：refs/ 里这个造型的图一起挪过去
    if ('folder' in b) {
      const nf = safeName(String(b.folder || '').trim() || l.name);
      if (nf !== l.folder) {
        if (c.looks.some(o => o !== l && o.folder === nf)) throw new Error(`已经有造型用文件夹「${nf}」了`);
        const map = {};
        for (const r of c.refs || []) if (r.look === l.id && inside(path.dirname(p), r.file) && fs.existsSync(path.join(path.dirname(p), r.file))) map[r.file] = moveRefFile(path.dirname(p), r.file, nf);
        applyRefMap('characters', id, c, map);
        const refsRoot = path.join(path.dirname(p), 'refs'), old = inside(refsRoot, l.folder || '');
        if (l.folder && old && old !== refsRoot && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
        l.folder = nf;
        fs.mkdirSync(path.join(path.dirname(p), 'refs', nf), { recursive: true });
      }
    }
    writeJsonAtomic(p, c);
    return l;
  },
  // 删造型：它的上传图变回共用，它的文件夹变成「没归类」。配方还在用的不让删
  'DELETE /api/characters/:id/looks/:look': async (req, { id, look }) => {
    const p = cardPath('characters', id);
    const c = readJson(p);
    const i = c.looks?.findIndex(x => x.id === look) ?? -1;
    if (i < 0) throw Object.assign(new Error('找不到这个造型'), { code: 404 });
    const users = listKind('recipes', 'recipe.json').filter(r => r.character === id && r.look === look).map(r => r.name || r.id);
    if (users.length) throw new Error('这些配方还在用这个造型，先别删：' + users.join('、'));
    const [gone] = c.looks.splice(i, 1);
    // 它的上传图挪回 refs/ 顶层（共用），空文件夹删掉
    const map = {};
    for (const r of c.refs || []) if (r.look === look) {
      if (fs.existsSync(path.join(path.dirname(p), r.file))) map[r.file] = moveRefFile(path.dirname(p), r.file, '');
      delete r.look;
    }
    applyRefMap('characters', id, c, map);
    // 色板里这个造型的颜色也跟着变成共用的（和图一样，不悄悄丢掉）
    for (const e of c.palette || []) if (e?.look === look) delete e.look;
    const old = path.join(path.dirname(p), 'refs', gone.folder || '');
    if (gone.folder && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
    writeJsonAtomic(p, c);
    return { ok: true };
  },
  // 整理文件名：先看清单，再确认
  'GET /api/characters/:id/rename-plan': (req, { id }) => {
    tidyCards();
    const c = readJson(cardPath('characters', id));
    return { ...renamePlan(id, c), slug: charSlug(c), lookSlugs: Object.fromEntries((c.looks || []).map(l => [l.id, lookSlug(l)])) };
  },
  'POST /api/characters/:id/rename': (req, { id }) => {
    tidyCards();
    const p = cardPath('characters', id);
    const c = readJson(p);
    const res = applyRenames(id, c);
    writeJsonAtomic(p, c);
    return res;
  },

  // 关联文件夹里的子文件夹：{ folder, ignore: true|false }
  'POST /api/characters/:id/folders': async (req, { id }) => {
    const b = await body(req);
    const p = cardPath('characters', id);
    const c = readJson(p);
    const set = new Set(c.ignoreFolders || []);
    if (b.ignore) { set.add(b.folder); for (const l of c.looks || []) if (linkOf(l) === b.folder) l.linkFolder = ''; }
    else set.delete(b.folder);
    c.ignoreFolders = [...set];
    if (!c.ignoreFolders.length) delete c.ignoreFolders;
    writeJsonAtomic(p, c);
    return { ok: true };
  },

  // 配方换一张参考图：{ version, slot, file }。这一版有出图记录就另存成下一版（打分要对得上用的是哪组图）
  'POST /api/recipes/:id/swap': async (req, { id }) => {
    const b = await body(req);
    const p = recipePath(id);
    const r = readJson(p);
    const v = r.versions?.find(x => x.id === b.version);
    if (!v) throw new Error('没有这个版本：' + b.version);
    const u = v.uploads?.find(x => x.slot === b.slot);
    if (!u) throw new Error('这一版没有' + b.slot);
    const file = String(b.file || '');
    const owner = /^(characters|styles)\/([^/]+)\//.exec(file);
    if (!owner || owner[2] !== (owner[1] === 'characters' ? r.character : r.style)) throw new Error('只能换成这个配方的角色或风格里的图');
    const disk = resolveData(file);
    if (!disk || !fs.existsSync(disk)) throw new Error('找不到这张图');
    if (u.file === file) return { version: v.id, created: false };
    const hasRuns = (r.runs || []).some(x => x.version === v.id);
    const change = { problem: `手动换图：${b.slot}`, fix: `${b.slot}：${u.file.split('/').pop()} → ${file.split('/').pop()}` };
    if (!hasRuns) {
      u.file = file;
      v.changes ||= [];
      v.changes.push(change);
      writeJsonAtomic(p, r);
      return { version: v.id, created: false };
    }
    const nums = r.versions.map(x => Number(/^v(\d+)/.exec(x.id)?.[1]) || 0);
    const nv = structuredClone(v);
    delete nv.draw; // 默认出法是挑这一版的图记的，新的一版重新挑
    nv.id = 'v' + (Math.max(0, ...nums) + 1);
    nv.date = today();
    nv.basedOn = v.id;
    nv.summary = `在 ${v.id} 基础上换了${b.slot}的参考图，提示词不变`;
    nv.changes = [change];
    nv.uploads.find(x => x.slot === b.slot).file = file;
    r.versions.push(nv);
    writeJsonAtomic(p, r);
    return { version: nv.id, created: true };
  },

  // 收藏、取消收藏：{ path, on, auto? }
  'POST /api/favorites': async (req) => { const b = await body(req); return setFav(b.path, !!b.on, !!b.auto); },

  'POST /api/pick-folder': async req => pickFolder((await body(req)).description || undefined),

  // 「换衣服用新配方」：看这个配方的版本各画的是哪套衣服（按每一版的参考图认），多于一套时可以把一套拆出去
  'GET /api/recipes/:id/split-plan': (req, { id }) => splitPlan(id),
  // 拆：{ look } 这套衣服的版本、出图、出图文件夹挪进新配方；原配方留下别的
  'POST /api/recipes/:id/split': async (req, { id }) => splitRecipe(id, String((await body(req)).look || '')),

  // 角色页「导出训练集」：?look=<造型 id>&trigger=<触发词> → 候选图和默认标注（lora.mjs）
  'GET /api/characters/:id/lora': (req, { id }, url) => loraFor(id, url.searchParams.get('look'), url.searchParams.get('trigger')),
  // 导出到文件夹：{ look, trigger, dest, items: [{ src, caption }] } → { dir, count }
  'POST /api/characters/:id/lora/export': async (req, { id }) => {
    const b = await body(req);
    const dest = String(b.dest || '').trim().replace(/^"(.*)"$/, '$1');
    if (!dest || !path.isAbsolute(dest)) throw new Error('请选一个文件夹（要写完整路径）');
    if (!fs.existsSync(dest) || !fs.statSync(dest).isDirectory()) throw new Error('找不到这个文件夹：' + dest);
    const abs = path.resolve(dest);
    for (const no of [DATA, APP_DIR]) if (abs === no || abs.startsWith(no + path.sep)) throw new Error('不能导出到 ArtLoom 自己的文件夹里，请换一个');
    const { files, folder } = loraFiles(id, b);
    const dir = writeFolder(abs, folder, files);
    return { dir, count: files.length / 2 };
  },

  // 桌面壁纸：现在的设置和壁纸文件夹
  'GET /api/wallpaper': () => wallpaperInfo(),
  // 换壁纸文件夹：{ folder }，传空字符串就是改回用幻灯片放映的文件夹
  'POST /api/wallpaper/folder': async (req) => {
    const b = await body(req);
    const dir = String(b.folder || '').trim().replace(/^"(.*)"$/, '$1');
    let abs = '';
    if (dir) {
      abs = path.resolve(dir);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('找不到这个文件夹：' + dir);
    }
    updateSettings(s => { if (abs) s.wallpaperFolder = abs; else delete s.wallpaperFolder; });
    return wallpaperInfo();
  },
  'POST /api/wallpaper/open': async () => {
    const { folder } = await wallpaperInfo();
    if (!folder || !fs.existsSync(folder)) throw new Error('尚未设置壁纸文件夹，请先选择');
    await showInFolder(folder);
    return { ok: true };
  },
  // 放进壁纸文件夹：{ path }（data 里的相对路径）
  'POST /api/wallpaper/copy': async (req) => copyToWallpapers((await body(req)).path),
  // 设成桌面背景：{ path }。正在幻灯片放映的话，Windows 会改成只放这一张（页面上先问过）
  'POST /api/wallpaper/set': async (req) => {
    const src = wallpaperSource((await body(req)).path);
    await wallpaperTool('set', src);
    return { ok: true };
  },

  // 在资源管理器里选中某个文件（data 里的相对路径）
  'POST /api/reveal': async (req) => {
    const b = await body(req);
    const p = resolveData(b.path || '');
    // 配方的出图文件夹还没建（比如刚加了新版本、新动作）：先建好再打开
    if (p && !fs.existsSync(p) && /^recipes\/[^/]+\/outputs(\/[^/]+){1,2}$/.test(b.path || '') && !path.extname(p)) fs.mkdirSync(p, { recursive: true });
    if (!p || !fs.existsSync(p)) throw new Error('找不到这个文件或文件夹');
    const isDir = fs.statSync(p).isDirectory();
    await showInFolder(p, isDir ? '' : path.dirname(p));
    return { ok: true };
  },

  // 打开在线工具的网页（即梦、Midjourney……）：{ tool: 工具 id, refresh }。网址只认工具清单里的 site，不收页面传来的网址。
  // 用 Edge 的应用窗口开（和 tools/start.ps1 开 ArtLoom 一样：平常的 Edge 资料，登录状态共用，图能直接拖回 ArtLoom），
  // app/open-site.ps1 再把它摆到 ArtLoom 旁边。这些网站都不让嵌进别的页面（X-Frame-Options: SAMEORIGIN），所以只能另开窗口。
  // refresh：这个工具上次开的窗口还开着，就带到前台按 F5（app/site-windows.mjs），返回 { refreshed, focused }；关了就照常另开一个（opened）。
  // 没有 Edge / Chrome（或不是 Windows）返回 { ok: false }，页面改用新标签页开。
  // { page: 网页 id }：「网页」标签里嵌不进来的网页（app/web-pages.mjs），网址同样只认列表里的；窗口按 page:<id> 记
  'POST /api/open-site': async (req) => {
    const b = await body(req);
    const pg = b.page && listPages().find(p => p.id === b.page);
    if (b.page && !pg) throw new Error('没有这个网页：' + b.page);
    const t = pg ? { id: 'page:' + pg.id, name: pg.name, site: pg.url } : listTools(DATA).find(t => t.id === b.tool);
    if (!t) throw new Error('没有这个出图工具：' + (b.tool || ''));
    if (!/^https?:\/\//i.test(t.site || '')) throw new Error(`「${t.name}」未填写网址（工具清单的 site）`);
    if (b.refresh) {
      const r = await siteWins.refresh(t.id);
      if (r.alive) return { ok: true, site: t.site, refreshed: !!r.refreshed, focused: !!r.focused };
    }
    if (!await openWindow(t.id, t.site)) return { ok: false, site: t.site };
    return { ok: true, site: t.site, opened: true, ...(process.env.RECIPE_OPEN_DRYRUN ? { dry: true } : {}) };
  },
  // 哪些在线工具的窗口（从 ArtLoom 开的）还开着：{ open: [工具 id] }。「模型与服务」菜单打开时问，开着的那行显示「刷新」
  'GET /api/site-windows': async () => ({ open: await siteWins.openIds() }),
  // 「模型与服务」菜单列哪些、有哪些模型来源（app/services.mjs）；开关一个网站：{ id, on }
  'GET /api/services': () => services(),
  'POST /api/services/site': async (req) => { const b = await body(req); return setMenuSite(String(b.id || ''), b.on === true); },
  // 「网页」标签的列表：加、删、改嵌入方式、重新检查（app/web-pages.mjs）
  ...webPageRoutes({ body }),
};

// 新建造型（只有角色有）：{ name, kind: 'outfit'|'base', slug?, folder?（关联文件夹里的子文件夹）, outfit?（服装描述） }
function newLook(id, b) {
  const p = cardPath('characters', id);
  const c = readJson(p);
  const name = String(b.name || '').trim();
  if (!name) throw new Error('造型要有个名字');
  c.looks ||= [];
  const look = { id: uniqueLookId(c, name), name, kind: b.kind === 'base' ? 'base' : 'outfit', outfit: String(b.outfit || '').trim(), promptBlock: '', pitfalls: [] };
  // folder 是 refs/ 里的文件夹；b.folder（页面上选的）是关联文件夹里对应的子文件夹
  look.folder = safeName(name);
  for (let k = 2; c.looks.some(l => l.folder === look.folder); k++) look.folder = `${safeName(name)}-${k}`;
  if (b.slug) look.slug = slugOf(b.slug);
  if (b.folder) {
    look.linkFolder = String(b.folder);
    for (const o of c.looks) if (linkOf(o) === look.linkFolder) o.linkFolder = '';
    c.ignoreFolders = (c.ignoreFolders || []).filter(f => f !== look.linkFolder);
  }
  if (c.ignoreFolders && !c.ignoreFolders.length) delete c.ignoreFolders; // 没关联文件夹的角色没有这一项
  fs.mkdirSync(path.join(path.dirname(p), 'refs', look.folder), { recursive: true });
  c.looks.push(look);
  writeJsonAtomic(p, c);
  return look;
}
