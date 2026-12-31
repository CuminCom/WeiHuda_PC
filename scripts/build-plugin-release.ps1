[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$CatalogEntryTemplate,
    [string]$ReleaseDirectory,
    [string]$PluginSource,
    [ValidateSet('evaluation','enrollment')] [string]$Plugin = 'evaluation',
    [string]$ManifestTemplate,
    [switch]$UnifiedDirectory,
    [string]$PreviousSignedDirectory,
    [ValidatePattern('^[0-9A-Za-z][0-9A-Za-z._+-]{0,79}$')] [string]$ReleaseTag,
    [ValidatePattern('^[0-9A-Za-z][0-9A-Za-z._-]{0,79}\.json$')] [string]$CatalogAssetName,
    [ValidateRange(1, 365)] [int]$CatalogValidityDays = 90
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $PluginSource) {
    $crate = if ($Plugin -eq 'enrollment') { 'enrollment-plugin' } else { 'evaluation' }
    $PluginSource = Join-Path (Split-Path -Parent $root) "WeiHuda_PC_Plugins/$crate"
}
$pluginRoot = (Resolve-Path -LiteralPath $PluginSource -ErrorAction Stop).Path
$cargoTomlPath = Join-Path $pluginRoot 'Cargo.toml'
if (-not (Test-Path -LiteralPath $cargoTomlPath -PathType Leaf)) { throw "Plugin Cargo.toml not found: $cargoTomlPath" }
$cargoToml = Get-Content -LiteralPath $cargoTomlPath -Raw -Encoding utf8
$packageSection = [regex]::Match($cargoToml, '(?ms)^\[package\]\s*(?<body>.*?)(?=^\[|\z)')
if (-not $packageSection.Success) { throw 'Plugin Cargo.toml has no [package] section.' }
$versionMatch = [regex]::Match($packageSection.Groups['body'].Value, '(?m)^version\s*=\s*"(?<version>[^"]+)"\s*(?:#.*)?$')
if (-not $versionMatch.Success) { throw 'Plugin Cargo.toml [package] section has no literal version.' }
$version = $versionMatch.Groups['version'].Value
if ($version -notmatch '^\d+\.\d+\.\d+([+-][0-9A-Za-z.-]+)?$') { throw 'Plugin Cargo.toml version is not a valid release version.' }
if (-not $ReleaseTag) {
    if ($ManifestTemplate) { throw 'A generic plugin release requires an explicit -ReleaseTag.' }
    $ReleaseTag = if ($Plugin -eq 'enrollment') { "enrollment-v$version" } else { "v$version" }
}
if (-not $CatalogAssetName) {
    $CatalogAssetName = if ($UnifiedDirectory) { 'plugin-catalog-v2.json' } elseif ($Plugin -eq 'enrollment') { 'enrollment-catalog.json' } else { 'plugin-catalog.json' }
}
if ($CatalogAssetName -ieq 'catalog-unsigned.json') { throw 'The catalogue asset name must differ from the unsigned input.' }

$templatePath = (Resolve-Path -LiteralPath $CatalogEntryTemplate -ErrorAction Stop).Path
$template = Get-Content -LiteralPath $templatePath -Raw -Encoding utf8 | ConvertFrom-Json
foreach ($field in @('id', 'publisher', 'summary', 'category')) {
    if ($null -eq $template.$field -or [string]::IsNullOrWhiteSpace([string]$template.$field)) {
        throw "Catalog template requires a non-empty '$field' field."
    }
}
if ($template.id -cnotmatch '^[a-z0-9_-]{1,64}$') { throw 'Catalog template has an invalid plugin ID.' }
if (!$ManifestTemplate) {
    $expectedId = if ($Plugin -eq 'enrollment') { 'hnu-course-enrollment' } else { 'hnu-course-evaluation' }
    if ($template.id -cne $expectedId) { throw "Catalog template id must be '$expectedId'." }
}
$allowedFields = @('id', 'publisher', 'summary', 'category')
if ($UnifiedDirectory) {
    $allowedFields += 'min_host_version'
    if ([string]::IsNullOrWhiteSpace($template.min_host_version)) { throw 'Unified directory entries require min_host_version.' }
} elseif ($PreviousSignedDirectory) { throw '-PreviousSignedDirectory requires -UnifiedDirectory.' }
$unknownFields = @($template.PSObject.Properties.Name | Where-Object { $_ -notin $allowedFields })
if ($unknownFields.Count -gt 0) { throw "Unsupported catalog template fields: $($unknownFields -join ', ')" }

if (-not $ReleaseDirectory) {
    $ReleaseDirectory = Join-Path $root "release/plugin-release/$ReleaseTag"
}
$outputDirectory = [IO.Path]::GetFullPath($ReleaseDirectory)
$parentDirectory = [IO.Path]::GetDirectoryName($outputDirectory)
if (-not (Test-Path -LiteralPath $parentDirectory -PathType Container)) {
    New-Item -ItemType Directory -Path $parentDirectory -Force | Out-Null
}
# Directory creation is the exclusive claim. It is intentionally retained on failure.
New-Item -ItemType Directory -Path $outputDirectory -ErrorAction Stop | Out-Null

$packageName = "$($template.id)-$version.whpkg"
$packagePath = Join-Path $outputDirectory $packageName
$unsignedPath = Join-Path $outputDirectory 'catalog-unsigned.json'
$signedPath = Join-Path $outputDirectory $CatalogAssetName
. (Join-Path $PSScriptRoot 'build-env.ps1')
$packageArgs = @{OutputPath = $packagePath; PluginSource = $pluginRoot; Plugin = $Plugin}
if ($ManifestTemplate) { $packageArgs.ManifestTemplate = $ManifestTemplate }
& (Join-Path $PSScriptRoot 'plugin-package.ps1') @packageArgs
if ($LASTEXITCODE -ne 0) { throw 'Plugin package build/signing failed.' }
if (-not (Test-Path -LiteralPath $packagePath -PathType Leaf)) { throw 'Package script did not produce the expected package.' }

$package = [IO.File]::ReadAllBytes($packagePath)
$header = [byte[]](0x57, 0x48, 0x50, 0x4b, 0x47, 0x31, 0, 0)
$headerMatches = $package.Length -ge 12
if ($headerMatches) {
    for ($i = 0; $i -lt $header.Length; $i++) { if ($package[$i] -ne $header[$i]) { $headerMatches = $false; break } }
}
if (-not $headerMatches) { throw 'Generated package has an invalid WHPKG1 header.' }
$manifestLength = [int]([uint32]$package[8] * 16777216 + [uint32]$package[9] * 65536 + [uint32]$package[10] * 256 + [uint32]$package[11])
if ($manifestLength -le 0 -or 12 + $manifestLength -gt $package.Length) { throw 'Generated package manifest length is invalid.' }
$signedManifest = [Text.Encoding]::UTF8.GetString($package, 12, $manifestLength) | ConvertFrom-Json
$manifest = $signedManifest.manifest
if (-not $manifest -or -not $signedManifest.signature) { throw 'Generated package does not contain a signed manifest.' }
if ($template.id -cne $manifest.id) { throw "Template id '$($template.id)' does not match package id '$($manifest.id)'" }
if ($manifest.version -cne $version) { throw "Package manifest version '$($manifest.version)' does not match plugin Cargo.toml version '$version'." }

$packageHash = (Get-FileHash -LiteralPath $packagePath -Algorithm SHA256).Hash.ToLowerInvariant()
$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$entry = [ordered]@{
    manifest = $manifest
    publisher = [string]$template.publisher
    summary = [string]$template.summary
    category = [string]$template.category
    package_sha256 = $packageHash
    package_url = "https://github.com/CuminCom/WeiHuda_PC_Plugins/releases/download/$ReleaseTag/$packageName"
}
$signer = Join-Path $root 'src-tauri/target/release/plugin_sign.exe'
$entries = @($entry)
if ($UnifiedDirectory) {
    $entry['min_host_version'] = [string]$template.min_host_version
    if ($PreviousSignedDirectory) {
        $previousPath = (Resolve-Path -LiteralPath $PreviousSignedDirectory).Path
        & $signer --verify-catalog $previousPath
        if ($LASTEXITCODE -ne 0) { throw 'Previous catalog signature verification failed.' }
        $previous = Get-Content -LiteralPath $previousPath -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
        foreach ($item in $previous.entries) {
            if ($item.manifest.id -ceq $entry.manifest.id) { continue }
            if ($previous.format -eq 1) { $item['min_host_version'] = '1.0.0' }
            $entries += $item
        }
    }
}
$unsignedCatalog = [ordered]@{
    format = if ($UnifiedDirectory) { 2 } else { 1 }
    issued_at = $now
    expires_at = $now + ($CatalogValidityDays * 86400)
    entries = $entries
}
$unsignedCatalog | ConvertTo-Json -Depth 32 -Compress | Set-Content -LiteralPath $unsignedPath -Encoding utf8

& $signer --catalog $unsignedPath $signedPath
if ($LASTEXITCODE -ne 0) { throw 'Plugin catalog signing failed.' }
& $signer --verify-catalog $signedPath
if ($LASTEXITCODE -ne 0) { throw 'Plugin catalog signature verification failed.' }

Get-FileHash -LiteralPath $packagePath, $signedPath -Algorithm SHA256 |
    ForEach-Object { '{0}  {1}' -f $_.Hash.ToLowerInvariant(), [IO.Path]::GetFileName($_.Path) }
Write-Output "Local plugin release files written to: $outputDirectory"
