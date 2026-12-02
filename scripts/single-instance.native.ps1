[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Executable
)

$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath $Executable).ProviderPath
$workspace = Split-Path -Parent $PSScriptRoot
$profile = Join-Path $workspace ".tmp\single-instance-webview-$([Guid]::NewGuid().ToString('N'))"
$priorProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$first = $null
$second = $null

# 桌面验证仅查询测试窗口状态，并在第二次启动前把第一个窗口最小化。
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MiraiSingleInstanceTestWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
}
'@

# 等待指定窗口状态，遇到预期之外的桌面或进程启动失败时明确超时退出。
function Wait-TestWindow {
    param([string]$Description, [scriptblock]$Condition)
    $limit = [DateTime]::UtcNow.AddSeconds(15)
    do {
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $limit)
    throw "等待 $Description 超时"
}

try {
    $env:WEBVIEW2_USER_DATA_FOLDER = $profile
    $first = Start-Process -FilePath $binary -PassThru -WindowStyle Hidden
    Wait-TestWindow '第一个主窗口' {
        $first.Refresh()
        if ($first.HasExited) { throw '第一个测试进程提前退出，请使用独立应用标识的构建。' }
        $first.MainWindowHandle -ne [IntPtr]::Zero -and $first.MainWindowTitle -eq 'MiraiPlayer'
    }
    $window = $first.MainWindowHandle
    foreach ($mode in @(6, 0)) {
        [void][MiraiSingleInstanceTestWindow]::ShowWindowAsync($window, $mode)
        Wait-TestWindow '主窗口最小化或隐藏' {
            if ($mode -eq 6) { [MiraiSingleInstanceTestWindow]::IsIconic($window) }
            else { ![MiraiSingleInstanceTestWindow]::IsWindowVisible($window) }
        }

        $second = Start-Process -FilePath $binary -PassThru -WindowStyle Hidden
        if (!$second.WaitForExit(15000)) { throw '重复启动创建了一个持续运行的进程。' }
        if ($second.ExitCode -ne 0) { throw "重复启动退出代码为 $($second.ExitCode)" }
        Wait-TestWindow '已有窗口恢复' {
            !$first.HasExited -and [MiraiSingleInstanceTestWindow]::IsWindowVisible($window) -and
                ![MiraiSingleInstanceTestWindow]::IsIconic($window)
        }
        $second.Dispose()
        $second = $null
    }
    Write-Output '通过 Windows 原生验证，重复启动进程退出，已最小化或隐藏的原主窗口恢复可见。'
} finally {
    foreach ($process in @($second, $first)) {
        if ($null -ne $process) {
            $process.Refresh()
            if (!$process.HasExited) {
                $process.Kill()
                [void]$process.WaitForExit(3000)
            }
            $process.Dispose()
        }
    }
    $env:WEBVIEW2_USER_DATA_FOLDER = $priorProfile
}
