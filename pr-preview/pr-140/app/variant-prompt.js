// 「其他写法」里的替换段 → 完整提示词。替换段的说明（label）写着换主提示词的哪一段：
//   「整段替换主提示词里的「画面：」那一段」          → 从「画面：」换到这一段结束（下一个空行或换行）
//   「整段替换“构图：”到“寒雾层次。”」                → 从「构图：」换到「寒雾层次。」（含）
// 说明里没写，但替换段自己以「xx：」开头的，也按「换掉主提示词里 xx： 那一段」处理。
// 拼不出来（主提示词里找不到要换的那段）返回 { error }，不瞎拼：出图花积分，宁可让人自己复制。
// 普通 <script>，在 app.js 前面加载；测试用 node:vm 跑同一个文件。
var VariantPrompt = (() => {
  const Q = '[“「"\'‘『]', E = '[”」"\'’』]';
  function span(label, text) {
    const m = String(label || '').match(new RegExp(`替换[^“「"'‘『]*${Q}([^”」"'’』]+)${E}(?:\\s*(?:到|至|一直到)\\s*${Q}([^”」"'’』]+)${E})?`));
    if (m) return { start: m[1].trim(), end: m[2] ? m[2].trim() : '' };
    const head = String(text || '').match(/^\s*([^\s：:]{1,8}[：:])/);
    return head ? { start: head[1], end: '' } : null;
  }
  // main：主提示词；extra：{ label, text }。返回 { prompt, replaced } 或 { error }
  function compose(main, extra) {
    main = String(main || ''); const text = String(extra?.text || '').trim();
    if (!text) return { error: '这一份是空的' };
    const s = span(extra?.label, text);
    if (!s) return { error: '说明里未填写换主提示词的哪一段' };
    const i = main.indexOf(s.start);
    if (i < 0) return { error: `主提示词里找不到「${s.start}」` };
    let j;
    if (s.end) {
      const k = main.indexOf(s.end, i + s.start.length);
      if (k < 0) return { error: `主提示词里「${s.start}」后面找不到「${s.end}」` };
      j = k + s.end.length;
    } else {
      const nl = main.indexOf('\n', i);
      j = nl < 0 ? main.length : nl;
    }
    return { prompt: main.slice(0, i) + text + main.slice(j), replaced: main.slice(i, j) };
  }
  return { compose, span };
})();
