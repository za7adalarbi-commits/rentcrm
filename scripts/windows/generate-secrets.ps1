$ErrorActionPreference = "Stop"

function New-HexSecret {
    param([int]$Bytes = 32)
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buf)
    return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

$gwToken = "rg_gw_" + (New-HexSecret -Bytes 32)
$hmacSecret = "rg_hmac_" + (New-HexSecret -Bytes 32)
$encKey = "rg_enc_" + (New-HexSecret -Bytes 32)
$syncSecret = "rg_sync_" + (New-HexSecret -Bytes 24)

Write-Host ""
Write-Host "=== Rental Gate CRM - Generated Secrets (Save in Windows .env AND Vercel Env Vars) ===" -ForegroundColor Cyan
Write-Host ("DB_GATEWAY_TOKEN=" + $gwToken)
Write-Host ("DB_GATEWAY_HMAC_SECRET=" + $hmacSecret)
Write-Host ("RG_ENCRYPTION_KEY=" + $encKey)
Write-Host ("SYNC_API_SECRET=" + $syncSecret)
Write-Host ""
Write-Host "WARNING: Keep these values private. Do NOT commit .env to Git!" -ForegroundColor Yellow
