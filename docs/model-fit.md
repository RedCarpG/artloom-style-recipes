# 按这台电脑推荐模型（设计）

「模型」页的「适合这台电脑」和 Civitai 页的判断小标。代码：`app/model-fit.mjs`（判断，纯函数）、`app/hw-detect.mjs`（从系统读显卡）、`app/defaults/model-catalog.json`（精选清单）、`app/public/model-fit.js`（画）、`tests/model-fit.test.mjs`、`tests/hw-detect.test.mjs`。

## 读硬件

不用开 ComfyUI：显卡、显存直接从系统读（`app/hw-detect.mjs`）。

| 项 | 从哪来 | 读不到时 |
|---|---|---|
| 显卡名、显存 | 依次试：`nvidia-smi --query-gpu=name,memory.total`（Windows、Linux，多张卡取显存最大的）→ Windows 注册表显示适配器类 `{4d36e968-…}` 各子键的 `HardwareInformation.qwMemorySize`（64 位）和 `DriverDesc`（AMD、Intel 独显）→ macOS `system_profiler SPDisplaysDataType` → ComfyUI `/system_stats`（开着才有） | 用上次存下的；从没读到过就标「没读到显卡」，让用户手填 |
| 内存 | Node 的 `os.totalmem()` | — |
| 硬盘剩余 | ComfyUI 所在盘（`fs.statfsSync`） | 不判断硬盘 |

- 每个命令最多等 3 秒，失败只是读不到。注册表按值名分开查（`reg query … /s /v DriverDesc` 等，各几十毫秒）；不带 `/v` 的 `/s` 要把驱动子键全列一遍，能慢到几十秒。不用 WMI 的 `AdapterRAM`（32 位，超过 4 GB 读错）。
- 核显、虚拟显卡（Intel UHD/Iris、AMD Radeon(TM) Graphics、Basic Display 等，或显存不到 1 GB）标「核显」，按没有独立显存算：模型都标无法运行。Apple 芯片是统一内存，显存按内存的 3/4 算（macOS 默认给显卡用的上限）。
- 先后：手填的 > 系统读到的 > ComfyUI 读到的 > 上次存下的。ComfyUI 开着时顺便核对，显存和系统读到的差 5% 以上时以系统的为准，悬停里写 ComfyUI 报的是多少。
- 读到就存进本机设置 `hardwareLast`（`gpu`、`vram`、`via` 读的办法、`at` 时间），一天内直接用、不跑命令；「模型」页的 ↻ 强制重读；老版本存的（没有 `via`）当没有记录，重读一次。测试用 `RECIPE_HW_DETECT=0` 关掉系统读取。
- 手填（「手填…」，存本机设置 `hardware: { vramGB, ramGB }`）优先，填了显存就什么都不读（多半是想看「换一张卡会怎样」）；清空改回自动。

## 判断规则（每个量化版本单独算）

一个模型 = 主模型 + 文本编码器 + VAE + LoRA 等配套文件，一起算。

- **可用显存** = 显存 − 1 GB（桌面、CUDA、ComfyUI 自己）；**可用内存** = 内存 − 8 GB（系统、浏览器、ComfyUI）。
- **出图时显卡里要有的** = 主模型（打包的 SDXL 底模按 72% 算画图部分）+ LoRA + 算图的激活值（图默认 1 GB，视频默认 3 GB，清单可写 `act`）。文本编码器、VAE 是轮流进显卡的，不和主模型叠加。
- **无法运行**（任一）：只有核显（没有独立显存）；显存低于清单写的 `minVramGB`；光算图的激活值就超过可用显存的 80%；所有文件加起来超过「可用显存 + 可用内存」；主模型超过 75% 要放内存（太慢）；量化要特定显卡（NVFP4 要 RTX 50 系）而这张不是。
- **可运行**（慢一些，原因写出来）：主模型超过 10% 放内存；文本编码器比可用显存大（放内存，换提示词时慢）；所有文件加起来超过可用内存（每次要从硬盘重读）。
- **流畅**：都不是。主模型放内存不到 10% 时写一句「少量放内存」，不降级（ComfyUI 分块加载，几乎感觉不到）。
- 硬盘：还要下的文件（已装的不算）比剩余空间大，加一句「硬盘不够：要 X，剩 Y」，不改结论。

阈值的依据：本机实测（8 GB 卡跑 Qwen-Image int8 时 ComfyUI 自动把放不下的放内存，能出、慢一些）和各模型官方说明里的显存要求；视频激活值按 Wan 480p/720p 社区报告取的整数。阈值都是 `model-fit.mjs` 开头的常量，测试按「几种电脑 × 几个模型」锁住结论，改了阈值要过一遍测试的期望。

## 推荐哪个量化

先比结论（流畅 > 可运行），再比「画质 − 放内存的比例」。画质：FP16/BF16 = 1，FP8/INT8/Q8 = 0.97，Q6 = 0.95，Q5_K_M = 0.93，Q4_K_M = 0.9，Q4_K_S = 0.88，Q3 = 0.8，Q2 = 0.65。Q4_K_S 以下只在更好的都跑不动时推荐；全都跑不动就指最小的那个（最接近能跑）。例：8 GB 显存 Wan 2.2 5B 推荐 Q4_K_M，FLUX.1 dev 推荐 Q4_K_S，24 GB 推荐 Q8 / BF16。

## 速度

- 装过、出过图的：出图记录（数据文件夹 `drafts/log.jsonl`）里这个方案（清单的 `schemes`）最近 20 单每张的中位数，标「实测」。
- 没装的：参数量 × 步数 × 工作量（1 = 1MP 一张图，视频按 480p/720p 约 5 秒算 20）× 0.27 秒 ÷ 显卡速度（相对一张中端卡的粗略倍数表，中端卡 = 1），放内存每 10% 慢约 15%，文本编码器在 CPU 上多 15 秒；标「估」。只当量级参考。

## 清单从哪来、怎么加

`app/defaults/model-catalog.json` 手写，不在运行时爬网页。每条：`id`、`name`、`uses`（anime / real / pixel / edit / video）、`released`、`note`（一句话）、`params`（十亿）、`steps`、`work`、`act`、`unit`（视频写「段」）、`quants`（`label`、`file`、`folder`、`bytes`、`source` 下载页、可选 `copies`（如 Wan 2.2 A14B 两个专家）、`gpu`）、`extras`（`role`: te / vae / lora，`file`、`folder`、`bytes`）、`license` 和 `licenseShort`、`recipes`（适合哪类配方）、`needs`（要装的 ComfyUI 插件）、`schemes`（对应的出图方案 id，用来找实测速度）、`modelFiles`。大小按 Hugging Face 文件列表的字节数填，拿不到确切数的写 `approx: true`。

加一条：照现有条目抄，文件大小从 Hugging Face 的文件列表拿；改完跑 `npm test -- tests/model-fit.test.mjs`。只想在自己电脑上加或藏：数据文件夹的 `model-catalog.json`（同 id 整条换掉，`"hidden": true` 去掉）。

## 界面

- 「模型」页「添加本地模型」里的「适合本机的模型」：标题行是硬件「显卡 · 显存 · 内存 · 硬盘」（从哪读的、什么时候读的进悬停）、「在 Civitai 搜索更多」、「手动填写硬件…」、↻；下面按用途（全部、动漫、写实、像素、改图、视频）切；一行一个模型：名字和一句话 · 下好能不能在 ArtLoom 里选（`schemes` 有的能，别的标「要自己配工作流」，视频标「只能在 ComfyUI 用」）· 流畅/能跑/跑不动（原因进悬停）· 合计大小 · 速度 · 「去下载 ↗」。展开换版本（量化）、看全部原因、包含的文件（装没装）、许可。装好的和跑不动的收在最后一行。
- Civitai 页：搜索结果卡片和详情里每个文件旁边同一个小标（同一个 `fitChip`），详情里标「最适合这台电脑」的文件；LoRA 按它的底模算。FP32 的底模（`fp` 写 fp32 或文件名带 fp32）ComfyUI 默认按半精度加载，显存、内存按文件大小的一半算，下载和硬盘仍按原大小，原因里写「FP32 文件，按半精度加载算」。

## 这次不做（数据格式已留位置）

- 一键下载（连同配套文件、暂停重试）：清单的每个文件都有 `file`、`folder`、`bytes`、`source`，以后按这些下。
- 视频生成：清单里视频模型已经在，`schemes` 以后接视频方案。
