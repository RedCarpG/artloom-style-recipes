# 打开 ArtLoom（启动 ArtLoom.cmd、快捷方式调用）：后台已经开着就只开一个窗口，不重启；没开就在后台开 node app\server.mjs
# （不留黑色窗口），等它连得上，再开窗口。-Restart（重启 ArtLoom.cmd 调用）：先关后台再开，正在出图就先弹窗问。
# 输出和出错信息写进 app\server.log、app\server-error.log；没起来（比如还没设数据文件夹）就弹窗显示出错原因，退出码 1。
# 中文写在这个文件里（带 BOM 的 UTF-8），不写进 .cmd：chcp 65001 之后 cmd 会把含中文的长命令行读错。
# 窗口：用 Edge 的应用窗口（msedge --app），没有地址栏和标签页，任务栏上单独一个图标；用的是平常的 Edge，
# 不另开一套浏览器进程，所以和在标签页里开差不多占内存，登录页、新标签页链接开在平常的 Edge 里。没装 Edge 就找 Chrome，都没有就用默认浏览器。
# -NoWindow -NoPrompt：ArtLoom 页面里的「重启后台」用（server.mjs 的 POST /api/restart）。页面已经开着、也已经问过「有图在出」，
# 所以不再开窗口、不再弹那个框；起不来时照样弹出错的框（页面那边连不上了，只能这样告诉用户）。
param([switch]$Restart, [switch]$NoWindow, [switch]$NoPrompt)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root
$Port = if ($env:PORT) { [int]$env:PORT } else { 17567 }  # 平时 17567（和 app\listen-error.mjs 的 DEFAULT_PORT 一样）；试验时设 PORT（和 RECIPE_DATA）另开一个，不碰正在用的
$Url = "http://localhost:$Port"

function Find-AppBrowser {
    foreach ($exe in 'msedge.exe', 'chrome.exe') {
        foreach ($hive in 'HKCU:', 'HKLM:') {
            $key = "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe"
            $p = (Get-ItemProperty $key -ErrorAction SilentlyContinue).'(default)'
            if ($p -and (Test-Path $p)) { return $p }
        }
    }
    return $null
}

function Open-Window {
    if ($NoWindow) { return }
    $b = Find-AppBrowser
    if ($b) { Start-Process $b -ArgumentList "--app=$Url" } else { Start-Process $Url }
}

function Show-Box([string]$Msg, [string]$Buttons = 'OK', [string]$Icon = 'Warning') {
    Add-Type -AssemblyName PresentationFramework
    return [Windows.MessageBox]::Show($Msg, 'ArtLoom', $Buttons, $Icon)
}

# 谁在占这个端口（只看监听的）：没有就返回 $null
function Get-PortOwner([int]$P = $Port) {
    $c = Get-NetTCPConnection -State Listen -LocalPort $P -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { return $null }
    return Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
}
function Test-Ours($proc) { return $proc.Name -eq 'node.exe' -and $proc.CommandLine -match 'app[\\/]server\.mjs' }

$owner = Get-PortOwner
$OwnerPort = $Port
# 换端口的迁移：以前默认是 4567。没设 PORT、新端口上没开、旧端口上还开着旧版 ArtLoom，就当成重启：关掉旧的，在新端口开。
# 旧页面连着 4567、跟不过来，所以这时总是开一个新窗口（-NoWindow 也开）。
$Legacy = $false
if (-not $owner -and -not $env:PORT) {
    $old = Get-PortOwner 4567
    if ($old -and (Test-Ours $old)) { $owner = $old; $OwnerPort = 4567; $Legacy = $true; $NoWindow = [switch]$false }
}
if ($owner) {
    if (-not (Test-Ours $owner)) {
        [void](Show-Box "$Port 端口被别的程序占着：$($owner.Name)（进程号 $($owner.ProcessId)），ArtLoom 开不了。`n关掉那个程序再打开 ArtLoom，或设环境变量 PORT 换个端口。")
        exit 1
    }
    if (-not $Restart -and -not $Legacy) { Open-Window; exit 0 }  # 已经开着：只开窗口，不重启（重启会丢掉正在出的图的进度）
    # 重启：先问后台有没有图在出（-NoPrompt：页面里已经问过了）
    $busy = $null
    try { $busy = Invoke-RestMethod "http://127.0.0.1:$OwnerPort/api/busy" -TimeoutSec 3 } catch { }
    if (-not $NoPrompt -and $busy -and $busy.running -gt 0) {
        $ans = Show-Box "还有 $($busy.running) 个图在出，重启会丢进度：图照样会存进 tmp\quick，但页面上看不到进度，配方页出的图也不会自动记进出图记录。`n`n确定重启吗？" 'YesNo' 'Warning'
        if ("$ans" -ne 'Yes') { exit 0 }
    }
    Stop-Process -Id $owner.ProcessId -Force
    for ($i = 0; $i -lt 50 -and (Get-PortOwner $OwnerPort); $i++) { Start-Sleep -Milliseconds 100 }
}

$p = Start-Process node -ArgumentList 'app\server.mjs' -WindowStyle Hidden -PassThru -RedirectStandardOutput 'app\server.log' -RedirectStandardError 'app\server-error.log'
for ($i = 0; $i -lt 100; $i++) {
    $up = $false
    try { (New-Object Net.Sockets.TcpClient('127.0.0.1', $Port)).Close(); $up = $true } catch { if ($p.HasExited) { break }; Start-Sleep -Milliseconds 100 }
    if ($up) { Open-Window; exit 0 }
}
if ($p.HasExited) {
    $msg = (Get-Content 'app\server-error.log' -Raw -Encoding UTF8)
    # 端口起不来时 server.mjs 只写人话（app\listen-error.mjs：被 Windows 预留、被别的程序占着、怎么办），原样弹出来
    if (-not $msg) { $msg = 'ArtLoom 没起来，app\server-error.log 里没有写原因。' }
    [void](Show-Box ($msg.Trim() + "`n`n（按 Ctrl+C 能复制这段话，也写在 app\server-error.log 里。）") 'OK' 'Error')
    exit 1
}
Open-Window  # 10 秒还没连上但还在跑：照常打开窗口，多半是慢
exit 0
