# 安装作图环境：在一台新电脑或新的工作区里，把 ArtLoom 要用的东西装好、查一遍。
# 双击项目根目录的「安装作图环境.cmd」，或者在 PowerShell 里运行：
#   tools\setup.ps1                  第一次会问用哪些出图模型；之后按上次选的装缺的、查一遍
#   tools\setup.ps1 -Models jimeng,qwen-image-2.1-turbo   直接指定用哪些模型（不问）；-Models none 一个都不用
#   tools\setup.ps1 -ChooseModels    重新选模型
#   tools\setup.ps1 -CheckOnly       只查不装
#   tools\setup.ps1 -UpgradeJimeng   重装（升级）即梦 CLI
#   tools\setup.ps1 -ComfyHome E:\ComfyUI   告诉 ArtLoom 这台电脑的 ComfyUI 便携版装在哪
#   tools\setup.ps1 -SkipLogin       不弹即梦登录
#   tools\setup.ps1 -DataDir E:\我的数据   数据文件夹放在别处（默认是项目的 data\；比如放进自己的私有 git 仓库），记进 dataDir
#   tools\setup.ps1 -DataRepo <git 地址>    数据文件夹还没有时从这个仓库克隆（一般和 -DataDir 一起用）
#   tools\setup.ps1 -NewData         不拉数据仓库，新建数据文件夹（带示例角色卡 examples\data）
# 数据（角色、风格、配方、出图）默认在项目的 data\（不进 git）。第一步找它：-DataDir 或已经写了的 dataDir 优先（是 git 仓库就拉最新），
# 都没有就用 data\。还没有的话，给了数据仓库地址就克隆，没有就新建（带示例角色卡）。只有放在别处时才记进 app\settings.local.json 的 dataDir。
# 能选的模型：jimeng（即梦，云端，花积分），和模型档案（app\defaults\models，数据文件夹的 models\ 里同名的优先）里 tool 是 ComfyUI 的（本机显卡出）。
# 选了哪些记在 app\settings.local.json 的 models（这台电脑自己的，不进 git），出图命令只用这些。
# 装到哪：都在项目里，不进 git
#   .local\bin\dreamina-canvas.exe        即梦 CLI（加进用户 PATH）——选了即梦才装
#   .claude\skills\dreamina-canvas-cli    即梦 Skill（Claude Code 在这个项目里读）；.agents\skills 里同一份（Codex 读）
#   .local\models\*.onnx                  打分裁手脸的检测模型（不管选哪个模型都要）
#   tmp\jimeng-state                      即梦 CLI 的任务记录（用户环境变量 DREAMINA_CANVAS_STATE_DIR）
# 即梦登录凭据由 CLI 自己存在系统里，不在项目里。ComfyUI 和它的大模型不自动下载，只检查缺哪些、该放哪。
# 本文件要存成带 BOM 的 UTF-8，Windows PowerShell 5.1 才认得中文。
[CmdletBinding()]
param([switch]$CheckOnly, [switch]$UpgradeJimeng, [switch]$SkipLogin, [string]$ComfyHome, [string[]]$Models, [switch]$ChooseModels, [string]$DataDir, [string]$DataRepo, [switch]$NewData)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$LocalDir = Join-Path $Root '.local'
$BinDir = Join-Path $LocalDir 'bin'
$ModelsDir = Join-Path $LocalDir 'models'
$StateDir = Join-Path $Root 'tmp\jimeng-state'
$ClaudeSkills = Join-Path $Root '.claude\skills'
$AgentsSkills = Join-Path $Root '.agents\skills'
$JimengExe = Join-Path $BinDir 'dreamina-canvas.exe'
$Settings = Join-Path $Root 'app\settings.local.json'
$Summary = New-Object System.Collections.Generic.List[string]
$Defaults = Join-Path $Root 'app\defaults'
# 默认的数据仓库地址：空着 = 没有数据仓库就新建数据文件夹。有自己的私有数据仓库用 -DataRepo <地址>（会记进本机设置的 dataRepo），或 -DataDir 指到已有的文件夹
$DefaultDataRepo = ''
$script:DataPath = $null

function Say($text) { Write-Host $text }
function Ok($text) { Write-Host "  [好] $text" -ForegroundColor Green; $Summary.Add("[好] $text") }
function Warn($text) { Write-Host "  [缺] $text" -ForegroundColor Yellow; $Summary.Add("[缺] $text") }
function Info($text) { Write-Host "       $text" -ForegroundColor DarkGray }
function Has($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Write-Utf8NoBom($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false))) }

function Add-UserPath($dir) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @(([string]$userPath -split ';') | Where-Object { $_ })
    if ($parts.TrimEnd('\') -notcontains $dir.TrimEnd('\')) {
        [Environment]::SetEnvironmentVariable('Path', (@($dir) + $parts) -join ';', 'User')
        Info "已把 $dir 加进用户 PATH（新开的终端才生效）"
    }
    if (($env:PATH -split ';').TrimEnd('\') -notcontains $dir.TrimEnd('\')) { $env:PATH = "$dir;$env:PATH" }
}

function Set-UserEnv($name, $value) {
    if ([Environment]::GetEnvironmentVariable($name, 'User') -ne $value) {
        [Environment]::SetEnvironmentVariable($name, $value, 'User')
        Info "已设用户环境变量 $name = $value"
    }
    Set-Item "Env:$name" $value
}

# ---------- 本机设置（app\settings.local.json） ----------
# 读不出来时：只读的地方当作没设置；要写回的（-ForWrite）直接停下，不能把整个设置冲掉（dataDir、models、comfyHome 全丢）
function Read-Settings([switch]$ForWrite) {
    if (Test-Path $Settings) {
        try { $s = Get-Content $Settings -Raw -Encoding UTF8 | ConvertFrom-Json; if ($s -is [pscustomobject]) { return $s }; throw '不是一个 JSON 对象' }
        catch { if ($ForWrite) { throw "本机设置 $Settings 读不出来（$($_.Exception.Message)），没有改它。先修好它再运行" } }
    }
    return [pscustomobject]@{}
}
function Save-Setting($name, $value) {
    $s = Read-Settings -ForWrite
    $s | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force
    Write-Utf8NoBom $Settings ($s | ConvertTo-Json -Depth 10)
}

# ---------- 数据文件夹（默认 data\，可以指到别处） ----------
function Step-Data {
    Say '0. 数据文件夹（角色、风格、配方、出图）'
    $s = Read-Settings
    $defaultData = [IO.Path]::GetFullPath((Join-Path $Root 'data'))
    $target = if ($DataDir) { $DataDir } elseif ($s.dataDir) { $s.dataDir } else { $defaultData }
    if (-not [IO.Path]::IsPathRooted($target)) { $target = Join-Path $Root $target }
    $target = [IO.Path]::GetFullPath($target)
    $repo = if ($DataRepo) { $DataRepo } elseif ($s.dataRepo) { $s.dataRepo } else { $DefaultDataRepo }
    if (Test-Path (Join-Path $target '.git')) {
        if ($CheckOnly) { Ok "数据文件夹在 $target" }
        elseif (git -C $target status --porcelain) { Ok "数据文件夹在 $target"; Info '里面有还没提交的改动，这次不拉最新（提交后再运行一次，或者自己 git pull）' }
        else {
            git -C $target pull --ff-only --quiet 2>&1 | ForEach-Object { Info $_ }
            if ($LASTEXITCODE -eq 0) { Ok "数据文件夹在 $target（已拉最新）" } else { Warn "数据仓库拉最新没成功（$target），自己进去 git pull 看看" }
        }
    } elseif (Test-Path $target) {
        Ok "数据文件夹在 $target（不是 git 仓库，不拉）"
    } elseif ($CheckOnly) {
        if ($repo -and -not $NewData) { Warn "数据文件夹 $target 还没有（运行 tools\setup.ps1 会从 $repo 克隆）" }
        else { Warn "数据文件夹 $target 还没有（运行 tools\setup.ps1 会新建一个）" }
        return
    } elseif ($NewData -or -not $repo) {
        if (-not (Has node)) { Warn '没装 Node.js，建不了数据文件夹：到 https://nodejs.org 装 LTS 版，装好重新运行'; return }
        $out = & node (Join-Path $Root 'app\datadir.mjs') --create $target 2>&1
        if ($LASTEXITCODE -ne 0) { Warn "新建数据文件夹没成功：$out"; return }
        Ok "新建了数据文件夹 $target（里面有一张示例角色卡 Cirra，不要可以在 ArtLoom 里删掉）"
        Info '想换电脑也能用：在这个文件夹里 git init，推到你自己的私有仓库（风格参考图多半是别人的作品，别公开）；换电脑时 tools\setup.ps1 -DataRepo <地址> -DataDir <放哪>'
    } else {
        if (-not (Has git)) { Warn '没装 git，拉不了数据仓库：装好 Git for Windows 再运行一次'; return }
        Info "从 $repo 克隆到 $target ……（第一次要几分钟）"
        git clone --quiet $repo $target 2>&1 | ForEach-Object { Info $_ }
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $target)) { Warn "克隆数据仓库没成功：看看有没有权限（gh auth login），或用 -DataRepo / -DataDir 指定；没有数据仓库就用 -NewData 新建一个"; return }
        Ok "数据仓库克隆到了 $target"
    }
    $script:DataPath = $target
    # 默认的 data\ 不用记；放在别处的才写 dataDir
    if (-not $CheckOnly -and $target -ne $defaultData -and $s.dataDir -ne $target) { Save-Setting 'dataDir' $target; Info "已记进 app\settings.local.json 的 dataDir（重启 ArtLoom 才生效）" }
    if ($DataRepo -and -not $CheckOnly) { Save-Setting 'dataRepo' $DataRepo }
}

# ---------- 能选的模型 ----------
# 分两大类：本地模型（ComfyUI 的模型档案，tool = ComfyUI，有工作流 comfy.workflow 的才能用出图命令）、
# 在线模型（出图工具清单 app\defaults	ools 和数据文件夹的 tools\ 里 kind = online、接了出图命令 draw 的，现在是即梦）。
# 没接出图命令的在线工具（如 Midjourney）只列出来，不能选
function Read-Layered($kind) {
    $files = @{}
    $dirs = @((Join-Path $Defaults $kind)); if ($script:DataPath) { $dirs += (Join-Path $script:DataPath $kind) }
    foreach ($d in $dirs) { Get-ChildItem $d -Filter *.json -ErrorAction SilentlyContinue | ForEach-Object { $files[$_.Name] = $_ } }  # 数据文件夹的盖过默认的
    foreach ($f in $files.Values | Sort-Object Name) { [pscustomobject]@{ Id = $f.BaseName; Json = (Get-Content $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json) } }
}
function Get-Catalog {
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($x in Read-Layered 'models') {
        $m = $x.Json
        if ($m.tool -ne 'ComfyUI') { continue }
        $note = '本机 ComfyUI 出图，不花钱，要 N 卡'
        if (-not $m.comfy.workflow) { $note += '；还没有工作流，出图命令用不了（先在 ArtLoom「模型」页导入）' }
        if ($m.status) { $note += "；档案状态：$($m.status)" }
        $list.Add([pscustomobject]@{ Id = $x.Id; Name = $m.name; Group = 'local'; Kind = 'comfy'; Note = $note; Profile = $m })
    }
    $script:ManualTools = @()
    foreach ($x in Read-Layered 'tools') {
        $t = $x.Json
        if ($t.kind -eq 'local') { continue }
        if (-not $t.draw) { $script:ManualTools += "$($t.name)（$($t.cost)）"; continue }
        $note = "在线出图，$($t.cost)，要$($t.name)账号登录"
        if ($t.draw -eq 'jimeng') { $note += '（Seedream 5.5 一张 2K 约 6 积分）' }
        $list.Add([pscustomobject]@{ Id = $x.Id; Name = $t.name; Group = 'online'; Kind = $t.draw; Note = $note; Profile = $null })
    }
    return $list
}

function Step-Choose($catalog) {
    Say '1. 用哪些出图模型'
    $saved = @((Read-Settings).models | Where-Object { $_ })
    $ids = @($catalog | ForEach-Object { $_.Id })
    $pick = $null
    if ($Models) {
        $pick = @($Models | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -ne 'none' })
    } elseif ($saved.Count -and -not $ChooseModels) {
        $pick = $saved
        Info '按上次选的（要改就加 -ChooseModels 重新选，或 -Models 直接指定）'
    } elseif ($CheckOnly) {
        Warn '这台电脑还没选出图模型：运行 tools\setup.ps1（会问），或 tools\setup.ps1 -Models jimeng,…'
        return @()
    } else {
        Say '   能用的模型：'
        $groupName = @{ local = '【本地模型】在这台电脑上用显卡出图，不花钱'; online = '【在线模型】在网站或接口上出图，花积分或订阅' }
        $lastGroup = ''
        for ($i = 0; $i -lt $catalog.Count; $i++) {
            $c = $catalog[$i]
            if ($c.Group -ne $lastGroup) { Say ('   ' + $groupName[$c.Group]); $lastGroup = $c.Group }
            Say ("   {0}. {1}  [{2}]" -f ($i + 1), $c.Name, $c.Id)
            Info $c.Note
        }
        if ($script:ManualTools.Count) { Info ('还没接出图命令的在线工具（在它的网站出，图拖回 ArtLoom）：' + ($script:ManualTools -join '、')) }
        $default = if ($saved.Count) { ($saved | ForEach-Object { [array]::IndexOf($ids, $_) + 1 } | Where-Object { $_ -gt 0 }) -join ',' } else { '' }
        $answer = Read-Host ("   要用哪些？写编号，用逗号隔开（如 1,2；写 0 一个都不用）" + $(if ($default) { "，直接回车 = $default" } else { '' }))
        if (-not $answer.Trim()) { $answer = $default }
        $pick = @()
        foreach ($t in ($answer -split '[,，\s]+' | Where-Object { $_ })) {
            if ($t -eq '0') { $pick = @(); break }
            $n = 0
            if ([int]::TryParse($t, [ref]$n) -and $n -ge 1 -and $n -le $catalog.Count) { $pick += $catalog[$n - 1].Id }
            elseif ($ids -contains $t) { $pick += $t }
            else { Warn "看不懂「$t」，跳过" }
        }
    }
    $unknown = @($pick | Where-Object { $ids -notcontains $_ })
    foreach ($u in $unknown) { Warn "没有「$u」这个模型（能选：$($ids -join '、')）" }
    $pick = @($pick | Where-Object { $ids -contains $_ } | Select-Object -Unique)
    if (-not $CheckOnly -and (($pick -join ',') -ne ($saved -join ',') -or -not (Test-Path $Settings) -or $null -eq (Read-Settings).models)) {
        Save-Setting 'models' ([object[]]$pick)
        Info '已记进 app\settings.local.json（这台电脑自己的设置）'
    }
    if ($pick.Count) { Ok ('用这些模型出图：' + (($pick | ForEach-Object { $id = $_; ($catalog | Where-Object { $_.Id -eq $id }).Name }) -join '、')) }
    else { Warn '一个出图模型都没选：出图命令用不了（ArtLoom 本身照常能用）' }
    return $pick
}

# ---------- Node.js（ArtLoom 本身） ----------
function Step-Node {
    Say '2. Node.js（ArtLoom 要 22 以上）'
    if (-not (Has node)) { Warn 'Node.js 没装：到 https://nodejs.org 装 LTS 版，装好重新运行'; return }
    $v = (& node --version).TrimStart('v')
    if ([int]($v.Split('.')[0]) -ge 22) { Ok "Node.js $v" } else { Warn "Node.js $v 太旧，要 22 以上" }
}

# ---------- Python + 打分裁手脸 ----------
$ModelFiles = [ordered]@{
    'hand_detect_v1.0_s.onnx' = 'https://huggingface.co/deepghs/anime_hand_detection/resolve/main/hand_detect_v1.0_s/model.onnx'
    'face_detect_v1.4_s.onnx' = 'https://huggingface.co/deepghs/anime_face_detection/resolve/main/face_detect_v1.4_s/model.onnx'
}

function Step-Python {
    Say '3. Python（打分时裁手和脸、修手修脸用）'
    $py = $null
    if (Has python) {
        $out = & python -c "import sys; print(sys.version.split()[0])" 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) { $py = $out }
    }
    if (-not $py) { Warn 'Python 没装（或只有 Windows 商店的占位程序）：到 https://www.python.org 装 3.10 以上，勾选 Add to PATH'; return }
    Ok "Python $py"
    $null = & python -c "import onnxruntime, PIL, numpy" 2>$null
    if ($LASTEXITCODE -eq 0) { Ok 'onnxruntime、Pillow、NumPy 已装'; return }
    if ($CheckOnly) { Warn 'Python 缺包：python -m pip install --user onnxruntime pillow numpy'; return }
    Info '安装 onnxruntime、Pillow、NumPy'
    & python -m pip install --user --quiet onnxruntime pillow numpy
    $null = & python -c "import onnxruntime, PIL, numpy" 2>$null
    if ($LASTEXITCODE -eq 0) { Ok 'onnxruntime、Pillow、NumPy 已装' } else { Warn 'Python 包没装上，看上面 pip 的报错' }
}

function Step-Models {
    Say '4. 手、脸检测模型'
    $old = Join-Path $env:LOCALAPPDATA 'style-recipes\models'
    if (-not $CheckOnly) { New-Item -ItemType Directory -Force $ModelsDir | Out-Null }
    foreach ($name in $ModelFiles.Keys) {
        $target = Join-Path $ModelsDir $name
        if (Test-Path $target) { Ok "$name"; continue }
        if ($CheckOnly) { Warn "$name 没有"; continue }
        $oldFile = Join-Path $old $name
        if (Test-Path $oldFile) {
            Move-Item $oldFile $target
            Info "从旧位置 $old 搬过来"
        } else {
            Info "从 Hugging Face 下载 $name"
            Invoke-WebRequest -UseBasicParsing $ModelFiles[$name] -OutFile "$target.part"
            Move-Item "$target.part" $target
        }
        Ok "$name"
    }
    if ((Test-Path $old) -and -not (Get-ChildItem $old -Force)) { Remove-Item $old }
}

# ---------- 即梦 CLI + Skill ----------
function Install-Jimeng {
    $dir = Join-Path $Root 'tmp\jimeng-install'
    New-Item -ItemType Directory -Force $dir | Out-Null
    $script = Join-Path $dir 'install.ps1'
    Info '从 jimeng.jianying.com 下载官方安装脚本'
    Invoke-WebRequest -UseBasicParsing 'https://jimeng.jianying.com/canvas-cli/install.ps1' -OutFile $script
    New-Item -ItemType Directory -Force $BinDir, $ClaudeSkills | Out-Null
    $env:DREAMINA_CANVAS_INSTALL_DIR = $BinDir
    $env:DREAMINA_CANVAS_SKILL_DIR = $ClaudeSkills
    try { & $script | ForEach-Object { Info $_ } }
    finally { Remove-Item Env:DREAMINA_CANVAS_INSTALL_DIR, Env:DREAMINA_CANVAS_SKILL_DIR -ErrorAction SilentlyContinue }
}

function Step-Jimeng($chosen) {
    Say '5. 即梦 CLI 和 Skill'
    if ($chosen -notcontains 'jimeng') {
        if (Test-Path $JimengExe) { Info '没选即梦；已经装的即梦 CLI 留着（出图命令不会用它）' } else { Info '没选即梦，跳过' }
        return
    }
    if ($CheckOnly) {
        if (Test-Path $JimengExe) { Ok "即梦 CLI 在 $JimengExe" } else { Warn '即梦 CLI 没装' }
    } else {
        if ($UpgradeJimeng -or -not (Test-Path $JimengExe)) { Install-Jimeng }
        Add-UserPath $BinDir
        New-Item -ItemType Directory -Force $StateDir | Out-Null
        Set-UserEnv 'DREAMINA_CANVAS_STATE_DIR' $StateDir
    }
    if (-not (Test-Path $JimengExe)) { return }
    $ver = (& $JimengExe --format json version | ConvertFrom-Json).data.version
    Ok "即梦 CLI $ver（$JimengExe）"

    # Skill：安装器装进 .claude\skills；Codex 读 .agents\skills，复制一份过去
    $src = Join-Path $ClaudeSkills 'dreamina-canvas-cli'
    $dst = Join-Path $AgentsSkills 'dreamina-canvas-cli'
    if (Test-Path (Join-Path $src 'SKILL.md')) {
        if (-not $CheckOnly) {
            if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
            New-Item -ItemType Directory -Force $AgentsSkills | Out-Null
            Copy-Item $src $dst -Recurse
        }
        Ok '即梦 Skill 在项目的 .claude\skills 和 .agents\skills（只在这个项目里加载，重开 AI 会话才读到）'
    } else { Warn '即梦 Skill 没装：运行 tools\setup.ps1 -UpgradeJimeng' }

    if ([Environment]::GetEnvironmentVariable('DREAMINA_CANVAS_STATE_DIR', 'User') -eq $StateDir) { Ok "即梦任务记录放在 $StateDir" }
    else { Warn "用户环境变量 DREAMINA_CANVAS_STATE_DIR 没指到 $StateDir（从 Claude 桌面版里跑 CLI 会报 local_state_io_failed）" }

    $env:DREAMINA_CANVAS_STATE_DIR = $StateDir
    $acct = & $JimengExe auth account --format json 2>$null
    if ($LASTEXITCODE -eq 0) {
        $credits = try { ($acct | ConvertFrom-Json).data.credits.available } catch { $null }
        Ok ('即梦已登录' + $(if ($credits) { "，剩余 $credits 积分" } else { '' })); return
    }
    if ($CheckOnly -or $SkipLogin) { Warn "即梦没登录：运行 dreamina-canvas auth login"; return }
    Say '   即梦还没登录。马上会打开授权网页，在网页里登录并确认，这里会自动等着（最多几分钟）。'
    & $JimengExe auth login
    $null = & $JimengExe auth account --format json 2>$null
    if ($LASTEXITCODE -eq 0) { Ok '即梦已登录' } else { Warn '即梦没登录成功：之后运行 dreamina-canvas auth login' }
}

# ---------- ComfyUI ----------
function Step-Comfy($chosen, $catalog) {
    Say '6. ComfyUI（本机模型出图）'
    $comfy = @($catalog | Where-Object { $_.Kind -eq 'comfy' -and $chosen -contains $_.Id })
    $s = Read-Settings
    if ($ComfyHome) {
        $ComfyHome = (Resolve-Path $ComfyHome).Path
        Save-Setting 'comfyHome' $ComfyHome
        $s = Read-Settings
        Info "已写进 app\settings.local.json：comfyHome = $ComfyHome（重启 ArtLoom 生效）"
    }
    if (-not $comfy.Count) { Info '没选本机模型，跳过'; return }

    $home_ = $s.comfyHome
    $from = '这台电脑的设置（app\settings.local.json）'
    if (-not $home_) {
        # ComfyUI 是各个本机模型共用的：没选的模型档案里写了装在哪也算
        $p = $catalog | Where-Object { $_.Kind -eq 'comfy' -and $_.Profile.comfy.home } | Select-Object -First 1
        if ($p) { $home_ = $p.Profile.comfy.home; $from = "模型档案 $($p.Id)" }
    }
    if (-not $home_) {
        # 都没写：和 ArtLoom 一样到常见位置找（app\comfy.mjs 的 detectComfyHome）
        $bases = @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | ForEach-Object { $_.Root }) + @($HOME, (Join-Path $HOME 'Desktop'), (Join-Path $HOME 'Downloads'), (Join-Path $HOME 'Documents'))
        foreach ($b in $bases) { foreach ($n in 'ComfyUI', 'ComfyUI_windows_portable') {
            $d = Join-Path $b $n
            if (-not $home_ -and (Test-Path (Join-Path $d 'python_embeded\python.exe')) -and (Test-Path (Join-Path $d 'ComfyUI\main.py'))) { $home_ = $d; $from = '常见位置（自动找到的）' }
        } }
        if ($home_ -and -not $CheckOnly) { Save-Setting 'comfyHome' $home_; Info "已写进 app\settings.local.json：comfyHome = $home_" }
    }
    if (-not $home_) { Warn 'ComfyUI：没写装在哪。装了的话运行 tools\setup.ps1 -ComfyHome <便携版文件夹>'; return }
    $py = Join-Path $home_ 'python_embeded\python.exe'
    $main = Join-Path $home_ 'ComfyUI\main.py'
    if (-not ((Test-Path $py) -and (Test-Path $main))) {
        Warn "ComfyUI：$home_ 里没找到便携版（来自$from）"
        Info '这台电脑装在别处：tools\setup.ps1 -ComfyHome <便携版文件夹>'
        Info '还没装：到 https://github.com/comfyanonymous/ComfyUI/releases 下载 Windows 便携版解压，再运行 tools\setup.ps1 -ComfyHome <解压的文件夹>'
        return
    }
    Ok "ComfyUI 便携版在 $home_（来自$from）"

    # 每个选了的本机出图方案：工作流在不在、用到的模型文件在不在。组成（底模、LoRA、工作流里读的文件）由 node app\schemes.mjs --needs 算，
    # 文件名、放哪、下载页、许可在模型文件档案（app\defaults\model-files，数据文件夹的 model-files\ 同名优先）。旧格式档案（还写着 files 文字）照旧从文字里找文件名
    $modelsRoot = Join-Path $home_ 'ComfyUI\models'
    $have = @{}
    if (Test-Path $modelsRoot) { Get-ChildItem $modelsRoot -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $have[$_.Name.ToLower()] = $_.FullName } }
    $needArgs = @((Join-Path $Root 'app\schemes.mjs'), '--needs') + @($comfy | ForEach-Object { $_.Id })
    if ($script:DataPath) { $needArgs += @('--data', $script:DataPath) }
    $needs = @{}
    $prevEnc = [Console]::OutputEncoding; [Console]::OutputEncoding = [Text.Encoding]::UTF8  # node 输出 UTF-8，不然中文名字读成乱码
    try { foreach ($n in @((& node @needArgs) | ConvertFrom-Json)) { $needs[$n.id] = $n } } catch { Warn "查方案的组成没成功：$($_.Exception.Message)" }
    finally { [Console]::OutputEncoding = $prevEnc }
    foreach ($c in $comfy) {
        $m = $c.Profile
        $need = $needs[$c.Id]
        $wf = $m.comfy.workflow
        if (-not $wf) { Warn "$($c.Name)：还没有工作流，出图命令用不了。在 ComfyUI 里「导出 (API)」，拖进 ArtLoom「模型」页这个模型的详情" }
        elseif ($need -and $need.workflows -and -not $need.workflows.generate) { Warn "$($c.Name)：找不到工作流 $wf（app\defaults\workflows 和数据文件夹的 workflows 里都没有）" }
        if ($need.error) { Warn "$($c.Name)：$($need.error)" }
        $missing = @(); $sources = @()
        if ($m.files) {
            foreach ($prop in $m.files.PSObject.Properties) {
                $names = [regex]::Matches([string]$prop.Value, '[\w.\-]+\.(?:safetensors|ckpt|gguf|pt|pth|bin|sft)\b', 'IgnoreCase') | ForEach-Object { $_.Value }
                if (-not $names) { Info "$($c.Name) 的「$($prop.Name)」档案里没写文件名，查不了：$($prop.Value)"; continue }
                foreach ($n in $names) { if (-not $have.ContainsKey($n.ToLower())) { $missing += "$($prop.Name)：$($prop.Value)" } }
            }
            if ($m.source) { $sources += @($m.source) }
        } elseif ($need) {
            foreach ($f in @($need.files)) {
                $leaf = ([string]$f.file -split '[\/]')[-1]
                if ($f.optional) { if (-not $have.ContainsKey($leaf.ToLower())) { Info "$($c.Name)：可选（$($f.optional)）$($f.type) $($f.name)：$($f.file) → ComfyUI\models\$($f.folder)，下载页 $(@($f.source) -join '  ')" }; continue }
                if (-not $have.ContainsKey($leaf.ToLower())) { $missing += "$($f.type) $($f.name)：$($f.file) → ComfyUI\models\$($f.folder)"; $sources += @($f.source) }
                if ($f.license) { Info "注意：$($f.name) 的许可：$($f.license)" }
            }
            foreach ($u in @($need.unknown)) { if ($u -and -not $have.ContainsKey((([string]$u -split '[\/]')[-1]).ToLower())) { $missing += "工作流里的文件（没登记）：$u" } }
        }
        if ($missing.Count) {
            Warn "$($c.Name)：ComfyUI 里缺 $($missing.Count) 个模型文件（不自动下载，下好放进 $modelsRoot 对应的文件夹）"
            $missing | Select-Object -Unique | ForEach-Object { Info $_ }
            if ($sources.Count) { Info ('下载页：' + (@($sources | Select-Object -Unique) -join '  ')) }
        } elseif ($wf) { Ok "$($c.Name)：工作流和模型文件都在" }
        foreach ($l in @($m.limits) | Where-Object { $_ -match '许可' }) { Info "注意：$l" }
    }
}

# ---------- 问 AI ----------
function Step-AI {
    Say '7. 「问 AI」用的 Claude Code / Codex'
    if (Has claude) { Ok 'Claude Code 已装（没登录的话运行一次 claude 登录）' }
    else { Warn 'Claude Code 没装：npm install -g @anthropic-ai/claude-code，再运行一次 claude 登录' }
    if (Has codex) { Ok 'Codex 已装（ArtLoom 用自己的登录：设置 → 登录 Codex）' } else { Info 'Codex 没装（可选）' }
}

Say "ArtLoom · 安装作图环境（$Root）"
if ($CheckOnly) { Say '只检查，不安装。' }
try { Step-Data } catch { Warn "数据文件夹出错：$($_.Exception.Message)" }
$catalog = Get-Catalog
$chosen = @()
try { $chosen = @(Step-Choose $catalog) } catch { Warn "选模型出错：$($_.Exception.Message)" }
foreach ($step in @({ Step-Node }, { Step-Python }, { Step-Models }, { Step-Jimeng $chosen }, { Step-Comfy $chosen $catalog }, { Step-AI })) {
    try { & $step } catch { Warn "出错：$($_.Exception.Message)" }
}
Say ''
Say '结果：'
$Summary | ForEach-Object { Say "  $_" }
Say ''
Say '装了新东西的话：重开终端和 AI 会话；改过 ComfyUI 位置、数据文件夹要重启 ArtLoom（双击 重启 ArtLoom.cmd）。'
