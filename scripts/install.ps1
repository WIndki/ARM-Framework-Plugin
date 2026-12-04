param(
  [ValidateSet("all", "dsh", "codex", "claude", "openclaw", "hermes")]
  [string]$HostTarget = "all",
  [ValidateSet("user", "workspace")]
  [string]$Scope = "user",
  [string]$Profile = "",
  [string]$Workspace = (Get-Location).Path,
  [switch]$NoUi,
  [switch]$DryRun,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

function Test-NodeVersion {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js >= 22.15.0 is required but was not found on PATH."
  }
  $raw = (node -p "process.versions.node").Trim()
  $parts = $raw.Split(".")
  $major = [int]$parts[0]
  $minor = [int]$parts[1]
  if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 15)) {
    throw "Node.js >= 22.15.0 is required (found v$raw)."
  }
}

Test-NodeVersion

$action = if ($Uninstall) { "uninstall" } else { "install" }
$cliArgs = @($action, $HostTarget, "--scope", $Scope, "--workspace", $Workspace)
if ($Profile) { $cliArgs += @("--profile", $Profile) }
if ($NoUi) { $cliArgs += "--no-ui" }
if ($DryRun) { $cliArgs += "--dry-run" }

if (Test-Path (Join-Path (Get-Location).Path "packages/cli/package.json")) {
  if (Test-Path (Join-Path (Get-Location).Path "pnpm-lock.yaml")) {
    pnpm install --frozen-lockfile
  } else {
    pnpm install --lockfile=false
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & node "./packages/cli/dist/bin.js" @cliArgs
  exit $LASTEXITCODE
}

$installed = $false
if (Get-Command pnpm -ErrorAction SilentlyContinue) {
  try {
    pnpm add -g "@windki/arm-cli" | Out-Null
    if ($LASTEXITCODE -eq 0 -and (Get-Command arm -ErrorAction SilentlyContinue)) {
      $installed = $true
    }
  } catch {}
}
if (-not $installed -and (Get-Command npm -ErrorAction SilentlyContinue)) {
  try {
    npm install -g "@windki/arm-cli" | Out-Null
    if ($LASTEXITCODE -eq 0 -and (Get-Command arm -ErrorAction SilentlyContinue)) {
      $installed = $true
    }
  } catch {}
}

if ($installed) {
  & arm @cliArgs
  exit $LASTEXITCODE
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "Could not install @windki/arm-cli from npm and git is unavailable for fallback clone."
}
$repoDir = Join-Path (Join-Path $env:USERPROFILE ".arm") "repo"
if (-not (Test-Path (Join-Path $repoDir ".git"))) {
  New-Item -ItemType Directory -Force -Path (Split-Path $repoDir) | Out-Null
  git clone --depth 1 "https://github.com/WIndki/ARM-Framework-Plugin.git" $repoDir
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  git -C $repoDir pull --ff-only
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Push-Location $repoDir
try {
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    corepack enable | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
      throw "pnpm is required to build ARM from source."
    }
  }
  if (Test-Path (Join-Path $repoDir "pnpm-lock.yaml")) {
    pnpm install --frozen-lockfile
  } else {
    pnpm install --lockfile=false
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & node "./packages/cli/dist/bin.js" @cliArgs
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
