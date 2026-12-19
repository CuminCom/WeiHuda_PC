[CmdletBinding()]
param(
 [Parameter(Mandatory)] [ValidateRange(1, 9999)] [int]$Revision,
 [ValidateRange(1, 30)] [int]$CatalogValidityDays = 7,
 [string]$PluginSource
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$revisionName = "netflow-preview-r$Revision"
$output = Join-Path $root "release/$revisionName"
$assetDir = Join-Path $root 'src-tauri/plugin-evaluation-stage-preview'
$workDir = Join-Path $root "release/evaluation-stage-work-r$Revision"
$readonlyAssets = Join-Path $root 'src-tauri/plugin-offline-preview'
$catalogSource = Join-Path $readonlyAssets 'plugin-catalog.json'
$packageName = 'hnu-course-evaluation-1.0.1.whpkg'
$baselinePackageName = 'hnu-course-evaluation-1.0.0.whpkg'
$catalogName = 'plugin-catalog.json'

# Refuse collisions before invoking Cargo or the signer. Never overwrite prior output/assets.
if (Test-Path -LiteralPath $output) { throw "Preview output already exists: $output" }
if (Test-Path -LiteralPath $assetDir) { throw "Stage asset directory already exists: $assetDir" }
if ((Test-Path -LiteralPath $workDir) -and (Get-ChildItem -LiteralPath $workDir -Force | Select-Object -First 1)) { throw "Stage work directory is not empty: $workDir" }
foreach ($path in @($catalogSource, (Join-Path $readonlyAssets $baselinePackageName))) {
 if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing signed baseline asset: $path" }
}

. (Join-Path $PSScriptRoot 'build-env.ps1')
New-Item -ItemType Directory -Path $workDir -Force | Out-Null
try {
 $packagePath = Join-Path $workDir $packageName
 & (Join-Path $PSScriptRoot 'plugin-package.ps1') -OutputPath $packagePath -PluginSource $PluginSource
 if ($LASTEXITCODE -ne 0) { throw 'Plugin package generation failed.' }

 # Read the signed manifest embedded in the newly built package. The signer
 # produced it; this script never handles or prints private key material.
 $package = [IO.File]::ReadAllBytes($packagePath)
 if ($package.Length -lt 12 -or $package[0] -ne 0x57 -or $package[1] -ne 0x48 -or $package[2] -ne 0x50 -or $package[3] -ne 0x4b -or $package[4] -ne 0x47 -or $package[5] -ne 0x31 -or $package[6] -ne 0 -or $package[7] -ne 0) { throw 'Generated plugin package has an invalid header.' }
 $manifestLength = [int]([uint32]$package[8] * 16777216 + [uint32]$package[9] * 65536 + [uint32]$package[10] * 256 + [uint32]$package[11])
 if ($manifestLength -le 0 -or 12 + $manifestLength -gt $package.Length) { throw 'Generated package manifest length is invalid.' }
 $signedManifest = [Text.Encoding]::UTF8.GetString($package, 12, $manifestLength) | ConvertFrom-Json
 if ($signedManifest.manifest.id -ne 'hnu-course-evaluation') { throw 'Generated package plugin ID does not match the approved evaluation plugin.' }

 $baseline = Get-Content -LiteralPath $catalogSource -Raw -Encoding UTF8 | ConvertFrom-Json
 $entry = @($baseline.entries | Where-Object { $_.manifest.id -eq 'hnu-course-evaluation' })
 if ($entry.Count -ne 1) { throw 'Baseline signed catalog must contain exactly one evaluation plugin entry.' }
 $entry[0].manifest = $signedManifest.manifest
 $entry[0].package_sha256 = (Get-FileHash -LiteralPath $packagePath -Algorithm SHA256).Hash.ToLowerInvariant()
 $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
 $unsigned = [ordered]@{ format = 1; issued_at = $now; expires_at = $now + ($CatalogValidityDays * 86400); entries = @($baseline.entries) }
 $unsignedPath = Join-Path $workDir 'plugin-catalog-unsigned.json'
 $signedPath = Join-Path $workDir $catalogName
 $unsigned | ConvertTo-Json -Depth 32 -Compress | Set-Content -LiteralPath $unsignedPath -Encoding utf8

 . (Join-Path $PSScriptRoot 'build-env.ps1')
 Push-Location -LiteralPath (Join-Path $root 'src-tauri')
 try {
  cargo build --release --bin plugin_sign
  if ($LASTEXITCODE -ne 0) { throw 'Plugin catalog signer build failed.' }
 } finally { Pop-Location }
 $signer = Join-Path $root 'src-tauri/target/release/plugin_sign.exe'
 & $signer --catalog $unsignedPath $signedPath
 if ($LASTEXITCODE -ne 0) { throw 'Stage preview catalog signing failed.' }
 & $signer --verify-catalog $signedPath
 if ($LASTEXITCODE -ne 0) { throw 'Stage preview catalog signature verification failed; signed assets were not copied.' }

 New-Item -ItemType Directory -Path $assetDir | Out-Null
 Copy-Item -LiteralPath $packagePath -Destination (Join-Path $assetDir $packageName)
 Copy-Item -LiteralPath $signedPath -Destination (Join-Path $assetDir $catalogName)

 Push-Location -LiteralPath $root
 try {
  npm.cmd run tauri -- build --ci --no-bundle --features plugin-evaluation-stage-preview --config src-tauri/tauri.netflow-preview.conf.json --config src-tauri/tauri.evaluation-stage-preview.conf.json -- --locked
  if ($LASTEXITCODE -ne 0) { throw 'Evaluation stage-preview build failed.' }
  New-Item -ItemType Directory -Path $output | Out-Null
  $prefix = "WeiHuda_PC-$revisionName"
  Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/weihuda-desktop.exe') -Destination (Join-Path $output "$prefix.exe")
  & (Join-Path $PSScriptRoot 'source-archive.ps1') -OutputPath (Join-Path $output "$prefix-source.zip") -IncludeEvaluationStagePreviewAssets
  if ($LASTEXITCODE -ne 0) { throw 'Stage preview source archive failed.' }
  $deliverables = @((Join-Path $output "$prefix.exe"), (Join-Path $output "$prefix-source.zip"))
  $deliverables | Get-FileHash -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($_.Path))" } | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding utf8
  Write-Host "Evaluation stage preview: $(Join-Path $output "$prefix.exe")"
 } finally { Pop-Location }
} finally {
 # Keep the versioned work directory for inspection and user-controlled cleanup.
 if (Test-Path -LiteralPath $workDir) {
  $workSize = (Get-ChildItem -LiteralPath $workDir -File -Recurse | Measure-Object -Property Length -Sum).Sum
  Write-Host ('Preserved stage work directory: {0} ({1:N0} bytes)' -f $workDir, $workSize)
 }
}
