param(
    [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [string]$TunnelName = "rentcrm-db",
    [string]$CloudflaredConfig = "$env:USERPROFILE\.cloudflared\config.yml"
)

$ErrorActionPreference = "Stop"

# Verify administrator privileges for registering ONSTART scheduled tasks
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Please run this script in PowerShell as Administrator (Run as Administrator)."
}

$runnerScript = Join-Path $ProjectRoot "scripts\windows\start-gateway.ps1"
$watchdogScript = Join-Path $ProjectRoot "scripts\windows\watchdog.ps1"
$cloudflaredExe = (Get-Command "cloudflared.exe" -ErrorAction SilentlyContinue).Source
if (-not $cloudflaredExe) {
    $candidates = @(
        "C:\Program Files (x86)\cloudflared\cloudflared.exe",
        "C:\Program Files\cloudflared\cloudflared.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Cloudflare.cloudflared*\cloudflared.exe"
    )
    foreach ($c in $candidates) {
        $resolved = Resolve-Path $c -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($resolved) { $cloudflaredExe = $resolved.Path; break }
    }
}

$settingsInfinite = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

$principalSystem = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

# 1. RentalGate-DbGateway
$gwAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runnerScript`" -Mode gateway -ProjectRoot `"$ProjectRoot`""
$gwTrigger = New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName "RentalGate-DbGateway" -Action $gwAction -Trigger $gwTrigger -Settings $settingsInfinite -Principal $principalSystem -Force | Out-Null
Write-Host "Registered Scheduled Task: RentalGate-DbGateway" -ForegroundColor Green

# 2. RentalGate-AutoSyncWorker
$wkAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runnerScript`" -Mode worker -ProjectRoot `"$ProjectRoot`""
$wkTrigger = New-ScheduledTaskTrigger -AtStartup
$wkTrigger.Delay = "PT15S"
Register-ScheduledTask -TaskName "RentalGate-AutoSyncWorker" -Action $wkAction -Trigger $wkTrigger -Settings $settingsInfinite -Principal $principalSystem -Force | Out-Null
Write-Host "Registered Scheduled Task: RentalGate-AutoSyncWorker" -ForegroundColor Green

# 3. RentalGate-Cloudflared (only if cloudflared binary & config exist)
if ($cloudflaredExe -and (Test-Path $CloudflaredConfig)) {
    $cfAction = New-ScheduledTaskAction -Execute $cloudflaredExe -Argument "tunnel --config `"$CloudflaredConfig`" run $TunnelName"
    $cfTrigger = New-ScheduledTaskTrigger -AtStartup
    $cfTrigger.Delay = "PT10S"
    Register-ScheduledTask -TaskName "RentalGate-Cloudflared" -Action $cfAction -Trigger $cfTrigger -Settings $settingsInfinite -Principal $principalSystem -Force | Out-Null
    Write-Host "Registered Scheduled Task: RentalGate-Cloudflared ($cloudflaredExe)" -ForegroundColor Green
} else {
    Write-Warning "Skipping RentalGate-Cloudflared registration (cloudflared.exe or $CloudflaredConfig not found yet). Install cloudflared and re-run this script after creating config.yml."
}

# 4. RentalGate-Watchdog (runs every 2 minutes)
$wdAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watchdogScript`" -ProjectRoot `"$ProjectRoot`""
$wdTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
$wdSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "RentalGate-Watchdog" -Action $wdAction -Trigger $wdTrigger -Settings $wdSettings -Principal $principalSystem -Force | Out-Null
Write-Host "Registered Scheduled Task: RentalGate-Watchdog (every 2 minutes)" -ForegroundColor Green

Write-Host ""
Write-Host "Starting tasks now..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName "RentalGate-DbGateway"
Start-ScheduledTask -TaskName "RentalGate-AutoSyncWorker"
if ($cloudflaredExe -and (Test-Path $CloudflaredConfig)) {
    Start-ScheduledTask -TaskName "RentalGate-Cloudflared"
}
Write-Host "Done! Use Get-ScheduledTask -TaskName 'RentalGate-*' to verify status." -ForegroundColor Cyan
