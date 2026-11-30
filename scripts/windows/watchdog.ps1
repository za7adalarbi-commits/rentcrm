param(
    [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [int]$GatewayPort = 4100,
    [string]$TunnelTaskName = "RentalGate-Cloudflared",
    [string]$GatewayTaskName = "RentalGate-DbGateway",
    [string]$WorkerTaskName = "RentalGate-AutoSyncWorker"
)

$ErrorActionPreference = "Continue"
$logsDir = Join-Path $ProjectRoot "logs"
if (-not (Test-Path $logsDir)) { New-Item -ItemType Directory -Path $logsDir | Out-Null }
$watchdogLog = Join-Path $logsDir "watchdog.log"

function Write-WatchdogLog {
    param([string]$Msg)
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Msg"
    Add-Content -Path $watchdogLog -Value $line -Encoding UTF8
}

# Rotate watchdog log if > 5 MB
if (Test-Path $watchdogLog) {
    if ((Get-Item $watchdogLog).Length -gt 5MB) {
        Move-Item $watchdogLog ($watchdogLog + ".old") -Force
    }
}

# 1. Check PostgreSQL Windows service
$pgSvc = Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($pgSvc -and $pgSvc.Status -ne "Running") {
    Write-WatchdogLog "PostgreSQL service '$($pgSvc.Name)' was $($pgSvc.Status). Restarting..."
    Start-Service -Name $pgSvc.Name -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
}

# 2. Check local DB Gateway /healthz
$gwHealthy = $false
try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:${GatewayPort}/healthz" -TimeoutSec 4 -Method Get
    if ($resp -and $resp.ok -eq $true) {
        $gwHealthy = $true
    }
} catch {
    $gwHealthy = $false
}

if (-not $gwHealthy) {
    Write-WatchdogLog "DB Gateway failed healthz on 127.0.0.1:${GatewayPort}. Triggering task '$GatewayTaskName'..."
    $task = Get-ScheduledTask -TaskName $GatewayTaskName -ErrorAction SilentlyContinue
    if ($task) {
        Stop-ScheduledTask -TaskName $GatewayTaskName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
        Start-ScheduledTask -TaskName $GatewayTaskName -ErrorAction SilentlyContinue
    } else {
        $runner = Join-Path $PSScriptRoot "start-gateway.ps1"
        Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$runner`" -Mode gateway -ProjectRoot `"$ProjectRoot`"" -WindowStyle Hidden
    }
}

# 3. Check Cloudflare Tunnel daemon
$cfProc = Get-Process -Name "cloudflared" -ErrorAction SilentlyContinue
if (-not $cfProc) {
    Write-WatchdogLog "cloudflared process not running. Triggering task '$TunnelTaskName'..."
    $cfTask = Get-ScheduledTask -TaskName $TunnelTaskName -ErrorAction SilentlyContinue
    if ($cfTask) {
        Start-ScheduledTask -TaskName $TunnelTaskName -ErrorAction SilentlyContinue
    }
}

# 4. Ensure AutoSync Worker task is running if registered
$wkTask = Get-ScheduledTask -TaskName $WorkerTaskName -ErrorAction SilentlyContinue
if ($wkTask -and $wkTask.State -ne "Running") {
    Write-WatchdogLog "AutoSync Worker task state was $($wkTask.State). Starting..."
    Start-ScheduledTask -TaskName $WorkerTaskName -ErrorAction SilentlyContinue
}
