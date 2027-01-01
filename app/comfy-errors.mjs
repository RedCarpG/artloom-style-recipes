// ComfyUI 的英文报错 → 原因和怎么办。出图出错（comfy.mjs）、启动失败（comfy-port.mjs 的 explainComfyExit）都用；认不出的返回 ''，照旧显示原文。
const RULES = [
  [/No space left|WinError 112|Errno 28|disk full/i, '硬盘空间不足。请清理 ComfyUI 所在的硬盘后重试'],
  [/paging file|WinError 1455|os error 1455|DefaultCPUAllocator|not enough memory: you tried/i, '内存不足。请关闭其他程序后重试，或换用更小的模型'],
  [/out of memory|OutOfMemory|Allocation on device/i, '显存不足。请关闭占用显卡的程序、减小图片尺寸，或换用更小的模型'],
  [/GPU is lost|device (?:was )?(?:lost|removed)|CUDA error: unknown error|CUDNN_STATUS_INTERNAL_ERROR|CUDA-capable device\(s\) is\/are busy/i, '显卡没有响应。请重启电脑后重试；反复出现时请更新显卡驱动，并检查散热和供电'],
  [/no kernel image is available|is not compatible with the current PyTorch/i, '显卡型号与这一版 ComfyUI 不匹配。较旧的显卡需要改用 CUDA 12.6 版的 ComfyUI'],
  [/driver on your system is too old|Torch not compiled with CUDA|No CUDA GPUs are available|cudaGetDeviceCount\(\) returned|access violation[\s\S]{0,300}torch[\\/]cuda|Found no NVIDIA driver/i, 'ComfyUI 无法使用显卡。请更新 NVIDIA 显卡驱动并重启电脑'],
  [/HeaderTooLarge|InvalidHeader|MetadataIncompleteBuffer|incomplete metadata|deserializing header|PytorchStreamReader failed/i, '模型文件损坏或未下载完整。请删除该文件后重新下载'],
];
const MODULE = /No module named ['"]?([\w.]+)/i;
export function explainComfyError(text) {
  // 启动日志里的普通提示行也会写「No module named」「unavailable」（查各种加速后端），不算出错
  const s = String(text || '').split('\n').filter(l => !/\[INFO\]/.test(l)).join('\n');
  const hit = RULES.find(([re]) => re.test(s))?.[1];
  if (hit) return hit;
  const m = MODULE.exec(s.trim().slice(-400)); // 真因为缺组件停下的，写在最后几行
  return m ? `ComfyUI 缺少组件 ${m[1]}。请运行 ComfyUI 文件夹里 update 中的更新程序后重试` : '';
}
// 人话在前，原文截短跟在后面（查问题、搜索要用）
export const withReason = (raw, max = 200) => { const why = explainComfyError(raw); return why ? `${why}（${String(raw).trim().replace(/\s+/g, ' ').slice(0, max)}）` : String(raw); };
