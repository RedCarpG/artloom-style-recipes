// 给 3D 模型绑定骨骼（一个 GLB → 带骨架和权重的 GLB）：和 model3d-providers.mjs 同一批档案、同一个 key，档案另写一栏 rigs。
// 出图命令（tools/draw.mjs 的 --rig）和后台都用这里；报价、只交一次、断了取回和视频、3D 模型共用（drawRemote）。
//
// 档案：rigs: [{ id, name, topologies: [体型], skeletons?: [骨骼命名，第一个是默认；只有两足能选], maxFaces, maxMB, textured?（true = 只收带贴图的）,
//         models?: { biped, other }（Tripo 接口：两足、其他体型各用哪一版）, price: { amount, currency, checked, perCredit?, estimate? }（写法同 models3d）, note? }]
// 一单：{ rig: { source: 本机 GLB, topology, skeleton?, asset?（Tripo 会员：这个模型本来就是在那边生成的，直接用它的编号，不用上传） } }
//
// 接口的样子照各家 2026-12 的文档写（Tripo 会员的参数是登录后读到的工具清单），只用假接口测过。只绑骨骼，不做动作、表情、头发物理。
import fs from 'node:fs';
import { MODEL3D_PROTOCOLS } from './model3d-providers.mjs';
import { findRigTask, submitRigTask } from './tripo-studio.mjs';
import { bearer, checkRemote, errorHint, failure, join, post, readBody, reason, submitRemote } from './remote-jobs.mjs';

export const TOPOLOGIES = { biped: '两足（人形）', quadruped: '四足', hexapod: '六足', octopod: '八足', avian: '鸟类', serpentine: '蛇形', aquatic: '水生', others: '其他' };
export const SKELETONS = { tripo: 'Tripo 默认', mixamo: 'Mixamo', unity: 'Unity', unreal: 'Unreal', vrm: 'VRM', actorcore: 'ActorCore' };

const CHECK_MS = Number(process.env.RECIPE_API_POLL_MS) || 3000;
// 上传模型、查能不能绑（免费）都在交单之前：这里失败的都算没交成
const before = (p, what, f) => f().catch(e => { throw failure(e.cause || e.name === 'TimeoutError' ? `${what}时连不上${p.name}：${e.cause?.message || e.message}` : e.message, { sent: 'no' }); });

const RIG_PROTOCOLS = {
  // https://developers.tripo3d.ai/en/docs/animations-rig 、animations-rig-check（免费）
  'tripo-v3': {
    async submit(p, m, { rig }, { key, fetch, ...x }) {
      const token = await before(p, '上传模型', async () => {
        const form = new FormData();
        form.append('file', new Blob([fs.readFileSync(rig.source)], { type: 'model/gltf-binary' }), 'model.glb');
        const res = await fetch(join(p.baseUrl, '/files'), { method: 'POST', headers: bearer(key), body: form, signal: AbortSignal.timeout(300e3) }), j = await readBody(res);
        if (!res.ok || !j.data?.file_token) throw new Error(`${p.name}未接受模型文件（${res.status}）：${reason(j, res)}${errorHint(res.status, reason(j, res))}`);
        return j.data.file_token;
      });
      // 明确说绑不了的才拦；检查本身没做成（超时、出错）不拦
      const t = MODEL3D_PROTOCOLS['tripo-v3'];
      let verdict = null;
      try {
        const c = await submitRemote(p, t, () => post(join(p.baseUrl, '/animations/rig-check'), bearer(key), { input: token }), { fetch });
        for (let i = 0; i < 40 && !verdict; i++) {
          const j = await readBody(await fetch(join(p.baseUrl, '/tasks/' + encodeURIComponent(c.id)), { headers: bearer(key), signal: AbortSignal.timeout(30e3) })), s = j.data?.status;
          if (s === 'success') verdict = j.data.output || {};
          else if (s && !['queued', 'running'].includes(s)) break;
          else await new Promise(r => setTimeout(r, CHECK_MS));
        }
      } catch { /* 查不了就直接绑，绑不成那边会报 */ }
      if (verdict?.riggable === false) throw failure(`${p.name}检查后认为这个模型不适合绑定骨骼${TOPOLOGIES[verdict.rig_type] ? `（识别为${TOPOLOGIES[verdict.rig_type]}）` : ''}`, { sent: 'no' });
      const biped = rig.topology === 'biped';
      return submitRemote(p, t, () => post(join(p.baseUrl, '/animations/rig'), bearer(key), { input: token, model: biped ? m.models.biped : m.models.other, rig_type: rig.topology, ...(biped && rig.skeleton ? { spec: rig.skeleton } : {}), out_format: 'glb' }), { fetch, ...x });
    },
    check: (p, r, x) => checkRemote(p, MODEL3D_PROTOCOLS['tripo-v3'], r, x),
  },
  // Tripo 会员：上传、导入、绑骨几步都在 tripo-studio.mjs；问状态、导出和生成 3D 模型一样
  'tripo-mcp': { submit: submitRigTask, find: findRigTask, check: (p, r, x) => MODEL3D_PROTOCOLS['tripo-mcp'].ask(p, r, x) },
  // https://docs.meshy.ai/en/api/rigging （v1）。只收人形、带贴图的，脸要朝 +Z；骨骼命名不能选
  'meshy-v2': {
    submit: (p, m, { rig }, { key, ...x }) => submitRemote(p, meshyRig, () => post(join(meshyV1(p), '/rigging'), bearer(key), { model_url: 'data:model/gltf-binary;base64,' + fs.readFileSync(rig.source).toString('base64') }), { ...x, timeoutMs: 300e3 })
      .then(r => (m.price?.perCredit ? { ...r, perCredit: m.price.perCredit, currency: m.price.currency } : r)),
    check: (p, r, x) => checkRemote(p, meshyRig, r, x),
  },
};
const meshyV1 = p => p.baseUrl.replace(/\/v2\/?$/, '/v1');
const meshyRig = { ...MODEL3D_PROTOCOLS['meshy-v2'], poll: (p, r, key) => ({ url: join(meshyV1(p), '/rigging/' + encodeURIComponent(r.id)), headers: bearer(key) }),
  read: (j, p, r) => ({ ...MODEL3D_PROTOCOLS['meshy-v2'].read(j, p, r), url: j.result?.rigged_character_glb_url }) };

export const rigsOf = p => (RIG_PROTOCOLS[p.modelProtocol] && Array.isArray(p.rigs) ? p.rigs : []);
export function findRig(providers, ref) {
  const s = String(ref || ''), i = s.indexOf(':'), p = i > 0 ? providers.find(x => x.id === s.slice(0, i)) : null, m = p && rigsOf(p).find(x => x.id === s.slice(i + 1));
  return m ? { provider: p, model: m } : null;
}
export const rigPrice = m => { const n = (m.price?.amount ?? NaN) * (m.price?.perCredit || 1); return n >= 0 ? { low: n, high: n, currency: m.price.currency || 'USD', approx: true, unit: '次' } : null; };
const named = (ids, words) => ids.map(id => ({ id, name: words[id] || id }));
export const itemRig = (p, m) => ({ id: `${p.id}:${m.id}`, name: m.name || m.id, provider: p.id, providerName: p.name, note: m.note || '', topologies: named(m.topologies, TOPOLOGIES), skeletons: named(m.skeletons || [], SKELETONS), maxFaces: m.maxFaces, textured: !!m.textured, price: rigPrice(m) });

// 这家收不收（不发请求）：有问题返回一句话。info 是 glb-info.mjs 看出来的
export function problemRig(p, m, rig, info, bytes = 0) {
  const n = m.name || m.id, w = x => (x >= 1e4 ? `${Math.round(x / 1000) / 10} 万` : x);
  if (!info) return '只能为 GLB 格式的 3D 模型绑定骨骼，这个文件不是，或已损坏';
  if (info.bones) return `这个模型已有骨架（${info.bones} 根骨骼），不用再绑定`;
  if (!info.faces) return '这个文件里没有网格，无法绑定骨骼';
  if (info.faces > m.maxFaces) return `模型有 ${w(info.faces)}面，${n} 最多 ${w(m.maxFaces)}面。请减面后导入，或重新生成并把面数设为 3 万左右`;
  if (bytes > m.maxMB * 1024 * 1024) return `文件有 ${Math.ceil(bytes / 1048576)} MB，${n} 最多 ${m.maxMB} MB`;
  if (m.textured && !info.textured) return `${n} 只支持带贴图的模型`;
  if (!m.topologies.includes(rig.topology)) return `${n} 不支持这种体型，能选：${m.topologies.map(x => `${x}（${TOPOLOGIES[x]}）`).join('、')}`;
  if (rig.skeleton && !m.skeletons?.includes(rig.skeleton)) return m.skeletons ? `${n} 没有这种骨骼命名，能选：${m.skeletons.join('、')}` : `${n} 不能选择骨骼命名`;
  if (rig.skeleton && rig.topology !== 'biped') return '只有两足（人形）能选择骨骼命名';
  return '';
}
export function quoteRig(p, m) {
  const pr = m.price, total = Math.round(pr.amount * (pr.perCredit || 1) * 1e4) / 1e4;
  return { kind: 'rig', count: 1, known: true, approx: true, total, currency: pr.currency, ...(pr.perCredit ? { credits: pr.amount } : {}),
    note: pr.estimate ? `这是 ${pr.checked} 查的官方参考值，实际扣除以${p.name}账户为准，ArtLoom 查不到余额` : `${pr.perCredit ? `从${p.name}账户扣 ${pr.amount} 积分，金额是折算的；` : ''}单价是 ${pr.checked} 查的，以${p.name}的账单为准` };
}
export const submitRig = (p, m, job, { fetch = globalThis.fetch, ...x } = {}) => RIG_PROTOCOLS[p.modelProtocol].submit(p, m, job, { fetch, ...x });
export const checkRig = (p, remote, x) => RIG_PROTOCOLS[p.modelProtocol].check(p, remote, { what: '绑定好的模型', ...x });
export const finderRig = (p, m, job, id) => { const f = RIG_PROTOCOLS[p.modelProtocol].find; return f ? key => f(p, { key, id }) : null; };
