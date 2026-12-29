param(
    [string]$TargetDir = "$env:USERPROFILE\.gemini\config\plugins\telemetry-panel"
)

$ErrorActionPreference = "Stop"

function Test-PythonVersion {
    param([string]$Cmd, [string[]]$ArgsPrefix = @())
    try {
        $ver = & $Cmd @ArgsPrefix -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $ver) { return $false }
        $parts = $ver.Trim().Split('.')
        if ($parts.Count -lt 2) { return $false }
        $major = [int]$parts[0]
        $minor = [int]$parts[1]
        return ($major -gt 3 -or ($major -eq 3 -and $minor -ge 9))
    } catch {
        return $false
    }
}

$pyCmd = $null
$pyHookPrefix = $null
if (Test-PythonVersion -Cmd "python") {
    $pyCmd = "python"
    $pyHookPrefix = "python"
} elseif (Test-PythonVersion -Cmd "py" -ArgsPrefix @("-3")) {
    $pyCmd = "py"
    $pyHookPrefix = "py -3"
} elseif (Test-PythonVersion -Cmd "python3") {
    $pyCmd = "python3"
    $pyHookPrefix = "python3"
}

if (-not $pyCmd) {
    Write-Error "未检测到 Python 3.9+，请先安装 Python 后再运行本脚本。"
    exit 1
}

$repoRoot = (Resolve-Path $PSScriptRoot).Path.Replace('\', '/')
$serverPath = "$repoRoot/server.py"
$hookPath = "$repoRoot/hooks/telemetry_hook.py"

if (-not (Test-Path $serverPath)) {
    Write-Error "未找到 $serverPath，请在仓库根目录执行 install.ps1。"
    exit 1
}

$resolvedRepo = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\', '/')
$resolvedTarget = [System.IO.Path]::GetFullPath($TargetDir).TrimEnd('\', '/')
if ($resolvedRepo -ieq $resolvedTarget) {
    Write-Host "检测到当前仓库目录就是目标插件目录: $resolvedTarget" -ForegroundColor Yellow
    Write-Host "为避免覆写受 Git 追踪的 plugin.json / mcp_config.json / hooks.json，已跳过写入。"
    Write-Host "当前检测到的 Python 命令: $pyHookPrefix（如与 mcp_config.json / hooks.json 中的 python 不一致，请按需手动修改。）"
    Write-Host "下一步: 在 Antigravity 设置 -> MCP Servers 中刷新 telemetry-panel_monitor（或重启客户端），然后在右侧栏 + 菜单或左侧 Plugins 打开「用量监控」。"
    exit 0
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$pluginJson = @{
    name = "telemetry-panel"
    description = "实时展示反重力会话的轮次步数、延迟、Token 速率、本次/会话缓存命中率、上下文占用量与人民币费用估算。"
} | ConvertTo-Json -Depth 4

$mcpArgs = if ($pyCmd -eq "py") { @("-3", $serverPath) } else { @($serverPath) }
$mcpConfig = @{
    mcpServers = @{
        monitor = @{
            command = $pyCmd
            args = $mcpArgs
        }
    }
} | ConvertTo-Json -Depth 5

$hooksConfig = @{
    "telemetry-timer" = @{
        enabled = $true
        PreInvocation = @(
            @{
                type = "command"
                command = "$pyHookPrefix `"$hookPath`""
                timeout = 5
            }
        )
        PostInvocation = @(
            @{
                type = "command"
                command = "$pyHookPrefix `"$hookPath`""
                timeout = 5
            }
        )
    }
} | ConvertTo-Json -Depth 6

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $TargetDir "plugin.json"), $pluginJson, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $TargetDir "mcp_config.json"), $mcpConfig, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $TargetDir "hooks.json"), $hooksConfig, $utf8NoBom)

Write-Host "已安装 telemetry-panel 插件挂载配置到: $TargetDir" -ForegroundColor Green
Write-Host "Python 命令: $pyHookPrefix"
Write-Host "源码指向: $repoRoot"
Write-Host "下一步: 在 Antigravity 设置 -> MCP Servers 中刷新 telemetry-panel_monitor（或重启客户端），然后在右侧栏 + 菜单或左侧 Plugins 打开「用量监控」。"
