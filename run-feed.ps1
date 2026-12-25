# Runs the campaign feed once. A Windows scheduled task ("OpenClip Campaign Feed")
# starts it every 10 minutes. Output goes to feed.log, trimmed to the last 2000 lines.
$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot
$log = Join-Path $PSScriptRoot 'feed.log'
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
$out = & node --env-file-if-exists=.env campaigns.js 2>&1 | Out-String
Add-Content -LiteralPath $log -Value "[$stamp] exit $LASTEXITCODE`r`n$($out.TrimEnd())" -Encoding utf8
$lines = Get-Content -LiteralPath $log -Encoding utf8
if ($lines.Count -gt 2000) { $lines[-2000..-1] | Set-Content -LiteralPath $log -Encoding utf8 }
