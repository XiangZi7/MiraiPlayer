[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Executable,
    [ValidateSet('最小化', '托盘隐藏')]
    [string[]]$States = @('最小化', '托盘隐藏')
)

$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath $Executable).ProviderPath
$workspace = Split-Path -Parent $PSScriptRoot
$profile = Join-Path $workspace ".tmp\single-instance-webview-$([Guid]::NewGuid().ToString('N'))"
$priorProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$first = $null
$second = $null
$firstLog = Join-Path $profile 'first-stderr.log'
$secondLog = Join-Path $profile 'second-stderr.log'

# 桌面验证仅查询测试窗口状态，并在第二次启动前把第一个窗口最小化。
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MiraiSingleInstanceTestWindow {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessageW(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);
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
    [void](New-Item -ItemType Directory -Path $profile)
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $profile 'browser'
    $first = Start-Process -FilePath $binary -PassThru -WindowStyle Hidden -RedirectStandardError $firstLog
    Wait-TestWindow '第一个主窗口' {
        $first.Refresh()
        if ($first.HasExited) { throw '第一个测试进程提前退出，请使用独立应用标识的构建。' }
        $first.MainWindowHandle -ne [IntPtr]::Zero -and $first.MainWindowTitle -eq 'MiraiPlayer'
    }
    $window = $first.MainWindowHandle
    foreach ($stateToRestore in $States) {
        if ($stateToRestore -eq '最小化') {
            # 发送标准系统命令，确保 Tauri 和 Win32 对最小化状态的记录一致。
            if (![MiraiSingleInstanceTestWindow]::PostMessageW($window, 0x0112, [UIntPtr]0xF020, [IntPtr]::Zero)) {
                throw '无法让测试窗口按系统状态最小化。'
            }
        } elseif (!$first.CloseMainWindow()) {
            throw '无法触发测试窗口的关闭到托盘事件。'
        }
        Wait-TestWindow "主窗口$stateToRestore" {
            if ($stateToRestore -eq '最小化') { [MiraiSingleInstanceTestWindow]::IsIconic($window) }
            else { !$first.HasExited -and ![MiraiSingleInstanceTestWindow]::IsWindowVisible($window) }
        }

        $second = Start-Process -FilePath $binary -PassThru -WindowStyle Hidden -RedirectStandardError $secondLog
        if (!$second.WaitForExit(15000)) { throw '重复启动创建了一个持续运行的进程。' }
        if ($second.ExitCode -ne 0) { throw "重复启动退出代码为 $($second.ExitCode)" }
        Wait-TestWindow "已有窗口从${stateToRestore}恢复" {
            if ($first.HasExited) { throw "原窗口进程提前退出 $($first.ExitCode)" }
            [MiraiSingleInstanceTestWindow]::IsWindowVisible($window) -and
                ![MiraiSingleInstanceTestWindow]::IsIconic($window)
        }
        Write-Output "验证通过 $stateToRestore"
        $second.Dispose()
        $second = $null
    }
    Write-Output 'Windows 重复启动回归通过。'
} catch {
    foreach ($log in @($firstLog, $secondLog)) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 20 }
    }
    throw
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
