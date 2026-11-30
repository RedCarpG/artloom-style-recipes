# 建「ArtLoom」快捷方式（建快捷方式.cmd 调用）：桌面和开始菜单各一个，带 ArtLoom 图标，点了和双击 启动 ArtLoom.cmd 一样。
# 想放任务栏：在桌面快捷方式上右键 → 固定到任务栏（不要固定开着的 ArtLoom 窗口：那样只开窗口，不开后台）。
# -Dir 只建到指定文件夹（测试用）。再跑一次会覆盖旧的，项目搬了位置就再跑一次。
param([string[]]$Dir)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Dir) { $Dir = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) }
$sh = New-Object -ComObject WScript.Shell
foreach ($d in $Dir) {
    # 改名前（2026-11-30）建的旧快捷方式指向已经删掉的旧 .cmd，顺手删掉
    $old = Join-Path $d '画风配方簿.lnk'
    if (Test-Path $old) { Remove-Item $old -Force; Write-Host "已删旧的：$old" }
    $lnk = $sh.CreateShortcut((Join-Path $d 'ArtLoom.lnk'))
    # 目标写 cmd.exe 而不是 .cmd 本身：直接指向 .cmd 的快捷方式不能固定到任务栏
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $lnk.Arguments = '/c "' + (Join-Path $Root '启动 ArtLoom.cmd') + '"'
    $lnk.WorkingDirectory = $Root
    $lnk.IconLocation = (Join-Path $Root 'app\public\icon.ico') + ',0'
    $lnk.WindowStyle = 7  # 最小化：启动时不闪黑色窗口
    $lnk.Description = '打开 ArtLoom'
    $lnk.Save()
    Write-Host "已建：$(Join-Path $d 'ArtLoom.lnk')"
}
