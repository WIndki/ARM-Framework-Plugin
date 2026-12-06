param(
  [ValidateSet("all", "dsh", "codex", "claude", "openclaw", "hermes")]
  [string]$HostTarget = "all",
  [ValidateSet("user", "workspace")]
  [string]$Scope = "user",
  [string]$Profile = "",
  [string]$Workspace = (Get-Location).Path,
  [switch]$NoUi,
  [switch]$DryRun,
  [switch]$Json,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

function Write-ProgressLine([string]$Message) {
  [Console]::Error.WriteLine($Message)
}

function Invoke-SetupStep([string]$Step, [string]$Command, [string[]]$Arguments, [switch]$AllowFailure) {
  $ErrorActionPreference = "Continue"
  $global:LASTEXITCODE = 1
  $commandOutput = & $Command @Arguments 2>&1
  $code = $global:LASTEXITCODE
  if ($code -ne 0) {
    Write-ProgressLine "Error: $Step failed (exit $code)."
    foreach ($line in $commandOutput) { Write-ProgressLine "$line" }
    if ($AllowFailure) { return $code }
    exit $code
  }
  if ($AllowFailure) { return 0 }
  return $commandOutput
}

function Install-FromSource {
  Write-ProgressLine "[3/4] Installing dependencies and building ARM..."
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    if (Get-Command corepack -ErrorAction SilentlyContinue) {
      Invoke-SetupStep "Enabling pnpm with Corepack" "corepack" @("enable") | Out-Null
    }
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
      throw "pnpm is required to build ARM from source."
    }
  }
  $lockfileFlag = if (Test-Path -LiteralPath "pnpm-lock.yaml") { "--frozen-lockfile" } else { "--lockfile=false" }
  Write-ProgressLine "Installing dependencies with pnpm..."
  Invoke-SetupStep "Installing dependencies" "pnpm" @("install", $lockfileFlag) | Out-Null
  Write-ProgressLine "Building ARM packages..."
  Invoke-SetupStep "Building ARM" "pnpm" @("build") | Out-Null
}

$action = if ($Uninstall) { "uninstall" } else { "install" }

function Invoke-Arm([string]$Command, [string[]]$Arguments) {
  Write-ProgressLine "[4/4] Running ARM $action for $HostTarget..."
  & $Command @Arguments
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    Write-ProgressLine "Error: ARM $action for $HostTarget failed (exit $code)."
    exit $code
  }
  if ($DryRun) {
    Write-ProgressLine "ARM $action preview completed."
  } else {
    Write-ProgressLine "ARM $action completed."
  }
}

$step = "Checking Node.js"
$repoDir = (Get-Location).Path
try {
  Write-ProgressLine "[1/4] Checking Node.js (>= 22.15.0)..."
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Install Node.js 22.15.0 or newer and add it to PATH."
  }
  $version = & node -p "process.versions.node"
  if ($LASTEXITCODE -ne 0) {
    Write-ProgressLine "Error: Checking Node.js failed (exit $LASTEXITCODE)."
    exit $LASTEXITCODE
  }
  if ($version -isnot [string] -or $version -notmatch '\A([0-9]+\.[0-9]+\.[0-9]+)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\z') {
    throw "Found invalid Node.js version '$version'. Install Node.js 22.15.0 or newer."
  }
  if ([version]$Matches[1] -lt [version]"22.15.0") {
    throw "Found Node.js v$version. Install Node.js 22.15.0 or newer."
  }
  Write-ProgressLine "Node.js v$version OK"

  $step = "Preparing ARM CLI"
  Write-ProgressLine "[2/4] Preparing ARM CLI..."
  $Workspace = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Workspace)
  $cliArgs = @($action, $HostTarget, "--scope", $Scope, "--workspace", $Workspace)
  if ($Profile) { $cliArgs += @("--profile", $Profile) }
  if ($NoUi) { $cliArgs += "--no-ui" }
  if ($DryRun) { $cliArgs += "--dry-run" }
  if ($Json) { $cliArgs += "--json" }

  if (Test-Path -LiteralPath "packages/cli/package.json") {
    Write-ProgressLine "Using the local ARM source checkout."
  } else {
    $globalCode = 1
    foreach ($manager in @("pnpm", "npm")) {
      if (-not (Get-Command $manager -ErrorAction SilentlyContinue)) { continue }
      Write-ProgressLine "Installing @windki/arm-cli globally with $manager..."
      $verb = if ($manager -eq "pnpm") { "add" } else { "install" }
      $globalCode = Invoke-SetupStep "Global installation with $manager" $manager @($verb, "-g", "@windki/arm-cli") -AllowFailure
      if ($globalCode -eq 0) {
        if (Get-Command arm -ErrorAction SilentlyContinue) {
          Write-ProgressLine "[3/4] Using the packaged ARM CLI."
          $step = "Running ARM $action for $HostTarget"
          Invoke-Arm "arm" $cliArgs
          exit 0
        }
        Write-ProgressLine "The installed arm command is unavailable on PATH."
        $globalCode = 1
      }
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
      Write-ProgressLine "Error: Preparing ARM CLI failed. The global CLI is unavailable and Git was not found."
      exit $globalCode
    }
    Write-ProgressLine "The global ARM CLI is unavailable. Building from Git source."
    $repoDir = Join-Path (Join-Path $env:USERPROFILE ".arm") "repo"
    if (Test-Path -LiteralPath (Join-Path $repoDir ".git")) {
      Write-ProgressLine "Updating ARM source in $repoDir..."
      Invoke-SetupStep "Updating ARM source" "git" @("-C", $repoDir, "pull", "--ff-only") | Out-Null
    } else {
      Write-ProgressLine "Cloning ARM into $repoDir..."
      New-Item -ItemType Directory -Force -Path (Split-Path $repoDir) | Out-Null
      Invoke-SetupStep "Cloning ARM source" "git" @("clone", "--depth", "1", "https://github.com/WIndki/ARM-Framework-Plugin.git", $repoDir) | Out-Null
    }
  }

  Push-Location -LiteralPath $repoDir
  try {
    $step = "Installing dependencies and building ARM"
    Install-FromSource
    $step = "Running ARM $action for $HostTarget"
    Invoke-Arm "node" (@("./packages/cli/dist/bin.js") + $cliArgs)
  } finally {
    Pop-Location
  }
} catch {
  Write-ProgressLine "Error: $step failed. $($_.Exception.Message)"
  exit 1
}
