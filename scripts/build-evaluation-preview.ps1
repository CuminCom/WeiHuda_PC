[CmdletBinding()]
param(
 [Parameter(Mandatory)] [ValidateRange(1, 9999)] [int]$Revision,
 [string]$SignedAssetsDirectory
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath "$PSScriptRoot/..").Path
$assets = "$root/src-tauri/plugin-offline-preview"
$output = "$root/release/netflow-preview-r$Revision"
if (Test-Path -LiteralPath $output) { throw "Preview output already exists: $output" }
$names = 'plugin-catalog.json', 'hnu-course-evaluation-1.0.0.whpkg'
if ($SignedAssetsDirectory) {
 $inputDir = (Resolve-Path -LiteralPath $SignedAssetsDirectory).Path
 New-Item -ItemType Directory -Path $assets -Force | Out-Null
 foreach ($name in $names) {
  $source = (Resolve-Path -LiteralPath "$inputDir/$name").Path
  if ($source -ne [IO.Path]::GetFullPath("$assets/$name")) { Copy-Item -LiteralPath $source -Destination "$assets/$name" }
 }
}
foreach ($name in $names) { if (!(Test-Path -LiteralPath "$assets/$name" -PathType Leaf)) { throw "Missing signed distribution file: $assets/$name" } }
. "$PSScriptRoot/build-env.ps1"
Push-Location -LiteralPath $root
try {
 npm.cmd run tauri -- build --ci --no-bundle --features plugin-offline-preview --config src-tauri/tauri.netflow-preview.conf.json --config src-tauri/tauri.evaluation-readonly-preview.conf.json -- --locked
 if ($LASTEXITCODE -ne 0) { throw 'Evaluation preview build failed.' }
 $prefix = "WeiHuda_PC-netflow-preview-r$Revision"
 New-Item -ItemType Directory -Path $output | Out-Null
 Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR/release/weihuda-desktop.exe" -Destination "$output/$prefix.exe"
 & "$PSScriptRoot/source-archive.ps1" -OutputPath "$output/$prefix-source.zip" -IncludeOfflineEvaluationPreviewAssets
 $files = "$output/$prefix.exe", "$output/$prefix-source.zip"
 $files | Get-FileHash -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($_.Path))" } | Set-Content -LiteralPath "$output/SHA256SUMS.txt" -Encoding utf8
 Write-Host "Evaluation preview: $output/$prefix.exe"
} finally { Pop-Location }
