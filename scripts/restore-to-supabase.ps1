<#
 Loads this PC's Printex database (3 staff accounts, 134 parts, stock, photos)
 into a NEW empty Supabase / Postgres database, then prints exactly what to
 paste into Render.

 Usage (PowerShell, in the project folder, Docker Desktop running):
   .\scripts\restore-to-supabase.ps1 "postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"

 Use the "Session pooler" string from Supabase -> Project Settings -> Database.
 The URL contains your DB password: don't paste it into chat or commit it.
#>
param([Parameter(Mandatory = $true)][string]$Url)

$ErrorActionPreference = "Stop"
$Url = $Url.Trim().Trim('"').Trim("'")
$Url = $Url -replace '^postgresql\+asyncpg://', 'postgresql://' -replace '^postgres://', 'postgresql://'
if ($Url -notmatch '^postgresql://') { throw "That doesn't look like a postgresql:// URL." }
if ($Url -match '\[YOUR-PASSWORD\]') { throw "Replace [YOUR-PASSWORD] with your real database password first." }

$root = Split-Path -Parent $PSScriptRoot
$dir  = Join-Path $root "backups"
New-Item -ItemType Directory -Force $dir | Out-Null
$dump = Join-Path $dir "printex_db.sql"

Write-Host "1/4  Exporting the local database..." -ForegroundColor Cyan
cmd /c "docker exec printex-db pg_dump -U postgres -d printex_db --no-owner --no-privileges > `"$dump`""
if ($LASTEXITCODE -ne 0) { throw "Export failed - is Docker running and the printex-db container up?" }

Write-Host "2/4  Checking the new database is reachable and empty..." -ForegroundColor Cyan
$tables = docker exec printex-db psql $Url -tAc "select count(*) from information_schema.tables where table_schema='public'"
if ($LASTEXITCODE -ne 0) { throw "Could not connect. Re-copy the Session pooler URL from Supabase (check the password)." }
if ([int]($tables | Select-Object -First 1).Trim() -gt 0) { throw "The target already has tables. Use a brand-new empty Supabase project." }

Write-Host "3/4  Loading data (about a minute)..." -ForegroundColor Cyan
cmd /c "docker exec -i printex-db psql `"$Url`" -v ON_ERROR_STOP=1 -q < `"$dump`" > nul"
if ($LASTEXITCODE -ne 0) { throw "Load failed - copy the red error above and send it to me." }

Write-Host "4/4  Verifying..." -ForegroundColor Cyan
docker exec printex-db psql $Url -tAc "select 'staff accounts: '||count(*) from users"
docker exec printex-db psql $Url -tAc "select 'parts: '||count(*) from products"

$async = $Url -replace '^postgresql://', 'postgresql+asyncpg://'
Write-Host ""
Write-Host "DONE. In Render -> your service -> Environment, set:" -ForegroundColor Green
Write-Host "  DATABASE_URL      = $async"
Write-Host "  DATABASE_URL_SYNC = $Url"
Write-Host "Save -> Render redeploys. Then open <your-render-url>/health and sign in on the Vercel site."
