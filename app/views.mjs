// 参考图的「图类」：头像正面、全身背面……（id 和 server.mjs 的 VIEWS 一样）
// - viewFromNote：从参考图说明认图类。说明是人看过图写的，比文件名可靠
//   （实际数据里见过：战斗装五张全身正面图的文件名都写着 back）
// - VIEW_TAGS：导出训练集时每种图类写的英文标签（danbooru 风格）

// 顺序有用：先认三视图、背面、侧面，最后才是「全身」「头像」这种宽的
const NOTE_RULES = [
  [/全身.*(三视图|转面)|(三视图|转面).*全身/, 'body-turnaround'],
  [/头像三视图|头部三视图|头部转面|头像.*转面/, 'head-turnaround'],
  [/表情/, 'expressions'],
  [/live2d/i, 'live2d-front'],
  [/拼(好)?的设定表|设定表拼图/, 'character-sheet'],
  [/设定表|设定图/, 'sheet'],
  [/全身.*背面|背面/, 'fullbody-back'],
  [/全身.*斜侧|全身.*45/, 'fullbody-45'],
  [/全身.*侧面|全身.*正侧/, 'fullbody-side'],
  [/全身/, 'fullbody-front'],
  [/半身/, 'halfbody'],
  [/(头像|脸).*(斜侧|45)/, 'portrait-45'],
  [/(头像|脸).*侧面/, 'portrait-side'],
  [/头像|脸部|五官/, 'portrait-front'],
  [/平铺/, 'outfit-flats'],
  [/特写/, 'closeup'],
  [/场景/, 'scene'],
];
// 只看说明的前两句（「全身正面，战斗装的底层：……」），后面常写着「看发尾」「看靴子」这类不是图类的话
export function viewFromNote(note) {
  const head = String(note || '').split(/[；;。\n]/)[0].split(/[，,：:]/).slice(0, 2).join('，');
  return (NOTE_RULES.find(([re]) => re.test(head)) || [])[1] || null;
}

// 整理文件名用：文件名认出的图类和说明认出的同属一类（都是全身、都是头像），只是方向不同时，按说明。
// 例：文件名写 fullbody-back、说明写「全身正面」→ fullbody-front。不同类的（文件名 scene、说明「半身」）不改，免得改出用户没想到的名字
const family = v => /^fullbody|^body-/.test(v || '') ? 'full' : /^portrait|^head-/.test(v || '') ? 'head' : v;
export function fixViewByNote(fileView, note) {
  const nv = viewFromNote(note);
  return fileView && nv && nv !== fileView && family(nv) === family(fileView) ? nv : fileView;
}

export const VIEW_TAGS = {
  'portrait-front': 'portrait, looking at viewer',
  'portrait-45': 'portrait, three-quarter view',
  'portrait-side': 'portrait, profile',
  'head-turnaround': 'portrait, multiple views',
  halfbody: 'upper body',
  'fullbody-front': 'full body, standing, front view',
  'fullbody-45': 'full body, standing, three-quarter view',
  'fullbody-side': 'full body, standing, from side',
  'fullbody-back': 'full body, standing, from behind',
  'body-turnaround': 'full body, multiple views, turnaround',
  'live2d-front': 'full body, standing, front view, arms apart, white background',
  sheet: 'character sheet',
  'character-sheet': 'character sheet, reference sheet',
  expressions: 'multiple views, expressions',
  closeup: 'close-up',
  'outfit-flats': 'clothes, no humans',
  scene: 'scenery',
  other: '',
};
