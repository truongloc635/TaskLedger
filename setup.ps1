# Cài đặt TaskLedger trên Windows.
# Chạy: powershell -ExecutionPolicy Bypass -File .\setup.ps1   (thêm -NoDocker nếu tự cài MySQL)
param([switch]$NoDocker)
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Chưa có Node.js. Cài Node 24 LTS (README mục 1), mở PowerShell mới rồi chạy lại.' -ForegroundColor Red
  exit 1
}
$setupArgs = @('scripts/setup.mjs')
if ($NoDocker) { $setupArgs += '--no-docker' }
& node @setupArgs
exit $LASTEXITCODE
