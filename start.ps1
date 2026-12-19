$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) { throw 'Install Python 3.12 and requirements.txt into .venv first.' }
if (!(Test-Path -LiteralPath '.env')) { throw 'Create .env with the required settings first.' }
foreach ($line in Get-Content -LiteralPath '.env') {
    if ($line.Trim() -eq '' -or $line.TrimStart().StartsWith('#')) { continue }
    $name, $value = $line -split '=', 2
    if ($name.Trim() -notin @('OPENAI_API_KEY', 'HAVEN_PASSWORD', 'HAVEN_ORIGIN', 'OPENAI_MODEL')) { throw 'Unsupported setting in .env.' }
    [Environment]::SetEnvironmentVariable($name.Trim(), $value.Trim(), 'Process')
}
if (!$env:OPENAI_API_KEY -or $env:OPENAI_API_KEY.StartsWith('<')) { throw 'Set your dedicated project API key in .env before starting Haven.' }
& $python -m uvicorn server:app --host 127.0.0.1 --port 8080 --workers 1 --no-proxy-headers --no-access-log
exit $LASTEXITCODE
