param(
    [ValidateSet("gateway", "worker", "both")]
    [string]$Mode = "gateway",
    [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
)

$ErrorActionPreference = "Stop"
Set-Location $ProjectRoot

$logsDir = Join-Path $ProjectRoot "logs"
if (-not (Test-Path $logsDir)) {
    New-Item -ItemType Directory -Path $logsDir | Out-Null
}

function Import-DotEnvFile {
    param([string]$Path)
    if (-not (Test-Path $Path)) {
        throw "Missing .env file at $Path. Copy .env.example to .env and fill your local PostgreSQL + Gateway values first."
    }
    Get-Content $Path -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -lt 1) { return }
        $key = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) { $val = $val.Substring(1, $val.Length - 2) }
        }
        if ($key) {
            [System.Environment]::SetEnvironmentVariable($key, $val, "Process")
        }
    }
}

Import-DotEnvFile -Path (Join-Path $ProjectRoot ".env")

$pgHost = if ($env:PGHOST) { $env:PGHOST } else { "127.0.0.1" }
$pgPort = if ($env:PGPORT) { [int]$env:PGPORT } else { 5432 }

# Verify local PostgreSQL TCP socket is reachable before launching
$pgUp = Test-NetConnection -ComputerName $pgHost -Port $pgPort -WarningAction SilentlyContinue
if (-not $pgUp.TcpTestSucceeded) {
    Write-Warning "PostgreSQL is not reachable on ${pgHost}:${pgPort}. Attempting to start Windows PostgreSQL service..."
    Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne "Running" } | Start-Service -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
}

function Rotate-LogIfLarge {
    param([string]$LogPath, [int64]$MaxBytes = 10MB)
    if (Test-Path $LogPath) {
        $info = Get-Item $LogPath
        if ($info.Length -gt $MaxBytes) {
            $bak = $LogPath + ".old"
            if (Test-Path $bak) { Remove-Item $bak -Force }
            Move-Item $LogPath $bak -Force
        }
    }
}

$tsxBin = Join-Path $ProjectRoot "node_modules\.bin\tsx.cmd"
if (-not (Test-Path $tsxBin)) {
    $tsxBin = "npx.cmd"
}

if ($Mode -eq "gateway") {
    $logFile = Join-Path $logsDir "gateway.log"
    Rotate-LogIfLarge -LogPath $logFile
    Write-Host "[$(Get-Date -Format 's')] Starting Rental Gate DB Gateway on $($env:GATEWAY_HOST):$($env:GATEWAY_PORT)..."
    if ($tsxBin -like "*npx.cmd") {
        & $tsxBin --yes tsx gateway/server.ts *>> $logFile
    } else {
        & $tsxBin gateway/server.ts *>> $logFile
    }
    exit $LASTEXITCODE
}
elseif ($Mode -eq "worker") {
    $logFile = Join-Path $logsDir "worker.log"
    Rotate-LogIfLarge -LogPath $logFile
    Write-Host "[$(Get-Date -Format 's')] Starting Rental Gate AutoSync Worker..."
    if ($tsxBin -like "*npx.cmd") {
        & $tsxBin --yes tsx scripts/auto-sync-worker.ts *>> $logFile
    } else {
        & $tsxBin scripts/auto-sync-worker.ts *>> $logFile
    }
    exit $LASTEXITCODE
}
else {
    $gwLog = Join-Path $logsDir "gateway.log"
    $wkLog = Join-Path $logsDir "worker.log"
    Rotate-LogIfLarge -LogPath $gwLog
    Rotate-LogIfLarge -LogPath $wkLog

    $gwProc = Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode gateway -ProjectRoot `"$ProjectRoot`"" -PassThru -WindowStyle Hidden
    $wkProc = Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode worker -ProjectRoot `"$ProjectRoot`"" -PassThru -WindowStyle Hidden
    Write-Host "Started Gateway (PID $($gwProc.Id)) and AutoSync Worker (PID $($wkProc.Id)). Logs: $logsDir"
}
