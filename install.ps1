$dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\deepseek'
$src = Join-Path $PSScriptRoot 'deepseek'

New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
Copy-Item -Path $src -Destination $dest -Recurse -Force

Write-Host "Installed DeepSeek plugin to $dest" -ForegroundColor Green
Write-Host "Open Antigravity and select 'DeepSeek' from the side pane '+' menu to configure your API key." -ForegroundColor Cyan
