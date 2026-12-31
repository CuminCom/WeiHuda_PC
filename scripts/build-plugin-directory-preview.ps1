[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$SignedDirectory,
  [Parameter(Mandatory)] [string[]]$Packages
)

$ErrorActionPreference = 'Stop'
$directoryFile = (Resolve-Path -LiteralPath $SignedDirectory).Path
$packageFiles = @($Packages | Resolve-Path -ErrorAction Stop | Select-Object -ExpandProperty Path)
$root = (Resolve-Path "$PSScriptRoot/..").Path
Push-Location $root
try {
  . ./scripts/build-env.ps1
  $release = Join-Path $root 'release'
  $numbers = Get-ChildItem -LiteralPath $release -Directory | ForEach-Object {
    if ($_.Name -match '^netflow-preview-r(\d+)$') { [int]$Matches[1] }
  }
  $number = 1 + ($numbers | Measure-Object -Maximum).Maximum
  $name = "WeiHuda_PC-netflow-preview-r$number"
  $output = Join-Path $release "netflow-preview-r$number"
  New-Item -ItemType Directory -Path $output | Out-Null
  $runtime = Join-Path $output 'enrollment-runtime'
  node --input-type=module -e 'import {prepareEnrollmentRuntime} from "./scripts/enrollment-runtime.mjs"; prepareEnrollmentRuntime(process.cwd(),process.argv[1]);' -- $runtime
  if ($LASTEXITCODE -ne 0) { throw 'Enrollment runtime staging failed.' }

  npm.cmd run tauri -- build --ci --no-bundle --features 'plugin-directory-preview,plugin-evaluation-submit,enrollment-plugin-host' --config src-tauri/tauri.netflow-preview.conf.json --config src-tauri/tauri.plugin-directory-preview.conf.json -- --locked
  if ($LASTEXITCODE -ne 0) { throw 'Plugin directory preview build failed.' }
  $executable = Join-Path $output "$name.exe"
  Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/weihuda-desktop.exe') -Destination $executable

  $pluginDirectory = Join-Path $output 'plugin-directory'
  New-Item -ItemType Directory -Path $pluginDirectory | Out-Null
  Copy-Item -LiteralPath $directoryFile -Destination (Join-Path $pluginDirectory 'plugin-catalog-v2.json')
  foreach ($package in $packageFiles) {
    if ([IO.Path]::GetExtension($package) -ne '.whpkg') { throw 'Expected a signed .whpkg file.' }
    Copy-Item -LiteralPath $package -Destination $pluginDirectory
  }

  $source = Join-Path $output "$name-source.zip"
  & ./scripts/source-archive.ps1 -OutputPath $source
  $portable = Join-Path $output "$name-portable.zip"
  Compress-Archive -LiteralPath $executable,$runtime,$pluginDirectory -DestinationPath $portable
  Get-FileHash -LiteralPath $executable,$source,$portable -Algorithm SHA256 |
    ForEach-Object { "$($_.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($_.Path))" } |
    Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding utf8
  Write-Host "Plugin directory preview: $executable"
} finally {
  Pop-Location
}
