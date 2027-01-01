// 用外部软件打开 3D 模型（作品、角色的 3D 定稿旁边的「打开」）：设置里选的「3D 查看软件」，没选用系统默认程序。直接打开原文件，这里不改它。
// 页面只传编号（openId），文件由后台在作品和角色定稿里找；解析真实路径后必须还在 drafts/ 或 characters/ 里，只认 .glb、.vrm，并核对文件头。
// 来源检查在 server.mjs 的 trusted()（只认本机页面）；局域网那边（lan.mjs）没有这个接口。
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.mjs';
import { body } from './http.mjs';
import { listKind, pickFolder } from './cards.mjs';
import { listDrafts, openId } from './drafts.mjs';
import { glbInfo } from './glb-info.mjs';
import { viewerArgs } from './open-file.mjs';
import { externalApp } from './external-app.mjs';
import { routes } from './routes.mjs';

const blenderName = p => 'Blender' + (path.basename(path.dirname(p)).match(/\d+\.\d+/)?.[0].replace(/^/, ' ') || '');
const viewer = externalApp({ key: 'modelViewer', what: '3D 查看软件', argsFor: viewerArgs,
  known: [[blenderName, 'Blender Foundation/Blender */blender.exe'], ['Blender（Steam）', 'Steam/steamapps/common/Blender/blender.exe'], ['Blender（Steam）', 'SteamLibrary/steamapps/common/Blender/blender.exe'],
    [blenderName, 'blender*/blender.exe'], [blenderName, 'Tools/blender*/blender.exe'], ['F3D', 'F3D/bin/f3d.exe'], ['MeshLab', 'VCG/MeshLab/meshlab.exe']] });

const missing = () => Object.assign(new Error('找不到这个 3D 模型，可能已删除或移动'), { code: 404 });
function modelById(id) {
  if (!/^[0-9a-f]{20}$/.test(String(id || ''))) throw missing();
  const rels = [...listDrafts(DATA).groups.flatMap(g => g.items.map(it => it.file)),
    ...listKind('characters', 'character.json').flatMap(c => (Array.isArray(c.models) ? c.models : []).map(m => `${c._dir}/${m?.file}`))];
  const rel = rels.find(r => openId(r) === id);
  if (!rel) throw missing();
  let real; try { real = fs.realpathSync(path.join(DATA, rel)); } catch { throw missing(); }
  const within = ['drafts', 'characters'].some(d => { try { return real.startsWith(fs.realpathSync(path.join(DATA, d)) + path.sep); } catch { return false; } });
  if (!within) throw new Error('模型不在作品或角色文件夹中，未打开');
  if (!openId(real) || !fs.statSync(real).isFile() || !glbInfo(real)) throw new Error('文件已损坏，或不是 GLB、VRM 模型，未打开');
  return real;
}

Object.assign(routes, {
  // 设置里的「3D 查看软件」：{ path, name, missing, found: [{ name, path }] }；存：{ path }，传空改回系统默认
  'GET /api/model-viewer': () => viewer.view(),
  'POST /api/model-viewer': async req => viewer.set((await body(req)).path),
  // 打开一个模型：{ id } → { viewer }；还没有能用的程序 → { choose: 原因 }，页面让用户选。只认编号，别的一概不收
  'POST /api/models3d/open': async req => {
    const file = modelById((await body(req)).id), choose = await viewer.why(file);
    return choose ? { choose } : { viewer: await viewer.launch(file) };
  },
  // 弹出 Windows 的选择文件窗口，挑一个程序：{ path }；只返回路径，存不存由用户点「保存」
  'POST /api/pick-program': () => process.env.RECIPE_PICK_PROGRAM ? { path: process.env.RECIPE_PICK_PROGRAM } : pickFolder('选择程序', { exe: true }), // 环境变量是测试用的，不弹窗口
});
