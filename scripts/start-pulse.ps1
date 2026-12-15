<#
  Pulse launcher: sets up everything on this computer and starts the server.
  Double-click start-pulse.bat in the main folder to run it.

  What it does, skipping anything already done:
    1. Installs Node.js and Docker Desktop if missing (with winget)
    2. Starts Docker Desktop and the PostgreSQL database
    3. Creates backend/.env with a random login secret
    4. Installs the packages of backend/, server/ and client/
    5. Creates the database tables and the demo users
    6. Builds the phone app
    7. Allows phones on the Wi-Fi to connect (Windows Firewall, asks first)
    8. Starts the server and opens the app in the browser

  Options (for testing): -Port 3001  -SkipFirewall  -NoBrowser
#>
param(
  [int]$Port = 3000,
  [switch]$SkipFirewall,
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$Host.UI.RawUI.WindowTitle = "Pulse server"

function Write-Step([string]$text) { Write-Host ""; Write-Host "==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

function Stop-WithError([string]$text) {
  Write-Host ""
  Write-Host "Pulse could not start: $text" -ForegroundColor Red
  exit 1
}

function Test-Command([string]$name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

# Windows PowerShell 5.1 turns redirected error output of programs into errors,
# so these checks run with errors allowed and look only at the exit code.
function Test-DockerReady {
  $ErrorActionPreference = "Continue"
  docker info *> $null
  return $LASTEXITCODE -eq 0
}

function Get-DatabaseHealth {
  $ErrorActionPreference = "Continue"
  return (docker inspect -f "{{.State.Health.Status}}" chat-postgres 2>$null)
}

function Update-PathFromSystem {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

# Runs a program and stops the launcher if it fails.
function Invoke-Checked([string]$what, [scriptblock]$command) {
  & $command
  if ($LASTEXITCODE -ne 0) { Stop-WithError "$what failed (exit code $LASTEXITCODE). See the messages above." }
}

function Install-WithWinget([string]$id, [string]$name) {
  if (-not (Test-Command "winget")) {
    Stop-WithError "$name is not installed and winget is not available. Install $name yourself, then run this again."
  }
  Write-Note "Installing $name (Windows may ask for permission)..."
  winget install --id $id --exact --silent --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) { Stop-WithError "installing $name failed. Install it yourself, then run this again." }
  Update-PathFromSystem
}

# True when node_modules is missing or older than package-lock.json.
function Test-NeedsInstall([string]$folder) {
  $lock = Join-Path $folder "package-lock.json"
  $marker = Join-Path $folder "node_modules\.package-lock.json"
  if (-not (Test-Path $marker)) { return $true }
  return (Get-Item $lock).LastWriteTime -gt (Get-Item $marker).LastWriteTime
}

function Test-PulseRunning([int]$p) {
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:$p/health" -TimeoutSec 2
    return $r.status -eq "running"
  } catch { return $false }
}

Write-Host "Pulse - setting up and starting the server" -ForegroundColor White
Write-Host "Folder: $Root"

if (Test-PulseRunning $Port) {
  Write-Ok "Pulse is already running on port $Port."
  if (-not $NoBrowser) { Start-Process "http://localhost:$Port" }
  exit 0
}

# 1. Node.js -----------------------------------------------------------------
Write-Step "1/8 Node.js"
$nodeOk = $false
if (Test-Command "node") {
  $v = [version]((node -v).TrimStart("v"))
  $nodeOk = ($v.Major -ge 22) -or ($v.Major -eq 20 -and $v.Minor -ge 19)
  if (-not $nodeOk) { Write-Note "Node.js $v is too old (Pulse needs 20.19 or newer)." }
}
if (-not $nodeOk) {
  Install-WithWinget "OpenJS.NodeJS.LTS" "Node.js"
  if (-not (Test-Command "node")) { Stop-WithError "Node.js was installed but is not found yet. Close this window and run it again." }
}
Write-Ok "Node.js $(node -v)"

# 2. Docker and the database -------------------------------------------------
Write-Step "2/8 Docker and the database"
if (-not (Test-Command "docker")) {
  Install-WithWinget "Docker.DockerDesktop" "Docker Desktop"
  Write-Host ""
  Write-Note "Docker Desktop is installed. Open it once and finish its setup"
  Write-Note "(it may ask you to restart the computer), then run start-pulse again."
  exit 0
}
if (-not (Test-DockerReady)) {
  $desktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
  if (-not (Test-Path $desktop)) { Stop-WithError "Docker is not running. Open Docker Desktop, then run this again." }
  Write-Note "Starting Docker Desktop (this can take a minute)..."
  Start-Process $desktop
  $deadline = (Get-Date).AddMinutes(3)
  do {
    Start-Sleep -Seconds 3
    $ready = Test-DockerReady
  } while (-not $ready -and (Get-Date) -lt $deadline)
  if (-not $ready) { Stop-WithError "Docker Desktop did not start within 3 minutes. Open it, wait until it says it is running, then run this again." }
}
if (Get-DatabaseHealth) {
  # The database container exists already (maybe from another copy of the project): reuse it.
  Invoke-Checked "Starting the database" { docker start chat-postgres | Out-Null }
} else {
  Invoke-Checked "Starting the database" { docker compose up -d }
}
$deadline = (Get-Date).AddMinutes(2)
do {
  Start-Sleep -Seconds 2
  $health = Get-DatabaseHealth
} while ($health -ne "healthy" -and (Get-Date) -lt $deadline)
if ($health -ne "healthy") { Stop-WithError "the database did not become ready. Check Docker Desktop for the chat-postgres container." }
Write-Ok "Database is ready."

# 3. backend/.env ------------------------------------------------------------
Write-Step "3/8 Settings (backend/.env)"
$envFile = Join-Path $Root "backend\.env"
if (Test-Path $envFile) {
  Write-Ok "Already there."
} else {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  $text = Get-Content (Join-Path $Root "backend\.env.example") -Raw
  $text = $text -replace 'JWT_SECRET=".*"', "JWT_SECRET=`"$secret`""
  [System.IO.File]::WriteAllText($envFile, $text)
  Write-Ok "Created with a new random login secret."
}

# 4. Packages ----------------------------------------------------------------
Write-Step "4/8 Packages"
foreach ($folder in @("backend", "server", "client")) {
  $path = Join-Path $Root $folder
  if (Test-NeedsInstall $path) {
    Write-Note "Installing packages in $folder/ (first time takes a few minutes)..."
    Push-Location $path
    Invoke-Checked "Installing packages in $folder/" { npm install --no-audit --no-fund }
    Pop-Location
  } else {
    Write-Ok "$folder/ is up to date."
  }
}

# 5. Database tables and demo users -------------------------------------------
Write-Step "5/8 Database tables and demo users"
Push-Location (Join-Path $Root "backend")
Invoke-Checked "Preparing the database code" { npx prisma generate }
Invoke-Checked "Creating the database tables" { npx prisma migrate deploy }
Invoke-Checked "Adding the demo users" { npx tsx scripts/seed.ts }
Pop-Location

# 6. Phone app ---------------------------------------------------------------
Write-Step "6/8 Phone app"
$built = Join-Path $Root "client\dist\index.html"
$needsBuild = -not (Test-Path $built)
if (-not $needsBuild) {
  $builtAt = (Get-Item $built).LastWriteTime
  $newer = Get-ChildItem -Recurse -File (Join-Path $Root "client\src"), (Join-Path $Root "client\public"), (Join-Path $Root "protocol\src"), (Join-Path $Root "client\index.html") |
    Where-Object { $_.LastWriteTime -gt $builtAt } | Select-Object -First 1
  $needsBuild = [bool]$newer
}
if ($needsBuild) {
  Push-Location (Join-Path $Root "client")
  Invoke-Checked "Building the app" { npm run build }
  Pop-Location
} else {
  Write-Ok "Already built and up to date."
}

# 7. Firewall ----------------------------------------------------------------
Write-Step "7/8 Phones on the same Wi-Fi"
$ruleName = "Pulse server (port $Port)"
if ($SkipFirewall) {
  Write-Note "Skipped."
} elseif (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue) {
  Write-Ok "Windows Firewall already allows phones to connect."
} else {
  Write-Host "    Phones can only connect if Windows Firewall allows port $Port on private networks."
  $answer = Read-Host "    Add that rule now? Windows will ask for permission (Y/N)"
  if ($answer -match '^[Yy]') {
    $cmd = "New-NetFirewallRule -DisplayName '$ruleName' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private"
    try {
      Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile", "-Command", $cmd
    } catch { }
    if (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue) { Write-Ok "Rule added." }
    else { Write-Note "Rule not added. Phones may not connect; this laptop still works." }
  } else {
    Write-Note "Skipped. Phones may not connect; this laptop still works."
  }
}

# 8. Start -------------------------------------------------------------------
Write-Step "8/8 Starting the server"
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
  Stop-WithError "port $Port is used by another program. Close it, then run this again."
}
if (-not $NoBrowser) {
  # Open the browser as soon as the server answers.
  Start-Job -ArgumentList $Port -ScriptBlock {
    param($p)
    for ($i = 0; $i -lt 60; $i++) {
      Start-Sleep -Seconds 1
      try {
        $r = Invoke-RestMethod -Uri "http://localhost:$p/health" -TimeoutSec 2
        if ($r.status -eq "running") { Start-Process "http://localhost:$p"; break }
      } catch { }
    }
  } | Out-Null
}
Write-Host ""
Write-Host "    Keep this window open while you use Pulse. Press Ctrl+C to stop it." -ForegroundColor White
Write-Host "    Use the 'Phones' address printed below on phones on the same Wi-Fi." -ForegroundColor White
Write-Host ""
$env:PORT = "$Port"
Push-Location (Join-Path $Root "server")
npx tsx src/server.ts
Pop-Location
