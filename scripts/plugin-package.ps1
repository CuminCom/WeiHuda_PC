[CmdletBinding()]
param(
 [switch]$DryRun,
 [string]$OutputPath,
 [string]$PluginSource,
 [ValidateSet('evaluation','enrollment')][string]$Plugin='evaluation',
 [string]$ManifestTemplate
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$settings = switch ($Plugin) {
 'evaluation' { @{Source='evaluation'; Module='weihuda_evaluation_plugin'; Package='hnu-course-evaluation-1.0.4.whpkg'; SignArgs=@()} }
 'enrollment' { @{Source='enrollment-plugin'; Module='weihuda_enrollment_plugin'} }
}
if (-not $PluginSource) { $PluginSource=Join-Path (Split-Path -Parent $root) "WeiHuda_PC_Plugins/$($settings.Source)" }
$manifestPath=Join-Path $PluginSource 'Cargo.toml'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
 throw "Plugin source not found: $PluginSource. Clone WeiHuda_PC_Plugins next to this repository or pass -PluginSource."
}
$sourceRoot=(Resolve-Path -LiteralPath $PluginSource).Path
if ($Plugin -eq 'enrollment' -and !$ManifestTemplate) {
 $ManifestTemplate = Join-Path $sourceRoot 'manifest.json'
}
$manifestText=Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8
$packageMatch=[regex]::Match($manifestText,'(?ms)^\[package\]\s*(?<body>.*?)(?=^\[|\z)')
$nameMatch=[regex]::Match($packageMatch.Groups['body'].Value,'(?m)^name\s*=\s*"(?<name>[^"]+)"\s*(?:#.*)?$')
$crateName=$nameMatch.Groups['name'].Value
if ($crateName -notmatch '^[A-Za-z][A-Za-z0-9_-]{0,63}$') { throw 'Cargo package name is missing or invalid.' }
if (!$ManifestTemplate -and $crateName -cne $settings.Module.Replace('_','-')) {
 throw "Cargo package name does not match the selected $Plugin signing profile."
}
$signArgs=$settings.SignArgs
if ($ManifestTemplate) {
 $templatePath=(Resolve-Path -LiteralPath $ManifestTemplate).Path
 $template=Get-Content -LiteralPath $templatePath -Raw -Encoding utf8 | ConvertFrom-Json
 $versionMatch=[regex]::Match($packageMatch.Groups['body'].Value,'(?m)^version\s*=\s*"(?<version>[^"]+)"\s*(?:#.*)?$')
 if (!$versionMatch.Success -or $template.version -cne $versionMatch.Groups['version'].Value) {
  throw 'The manifest template version must match the Cargo package version.'
 }
 if ($template.id -cnotmatch '^[a-z0-9_-]{1,64}$' -or $template.version -notmatch '^\d+\.\d+\.\d+([+-][0-9A-Za-z.-]+)?$') {
  throw 'Plugin manifest template ID or version is invalid.'
 }
 $settings.Package="$($template.id)-$($template.version).whpkg"
 $signArgs=@('--manifest',$templatePath)
}
$wasmTarget=Join-Path $root 'src-tauri/target'
$target=Join-Path $wasmTarget "wasm32-unknown-unknown/release/$($crateName.Replace('-','_')).wasm"
Push-Location -LiteralPath $sourceRoot
try {
 cargo build --locked --release --target wasm32-unknown-unknown --target-dir $wasmTarget
 if ($LASTEXITCODE -ne 0) { throw "$Plugin plugin Wasm build failed." }
} finally { Pop-Location }
$signer=Join-Path $root 'src-tauri/target/release/plugin_sign.exe'
Push-Location (Join-Path $root 'src-tauri')
try { cargo build --locked --release --bin plugin_sign; if ($LASTEXITCODE -ne 0) { throw 'Plugin signer build failed.' } } finally { Pop-Location }
if ($DryRun) { & $signer @signArgs $target; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Write-Output "允许生成的文件：$target；$signer 及 Cargo 构建元数据。不会生成 .whpkg。"; exit 0 }
if (-not $OutputPath) { $OutputPath=Join-Path $root "release/plugin-packages/$($settings.Package)" }
$full=[IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $full) { throw "输出文件已存在，拒绝覆盖：$full" }
New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($full)) | Out-Null
& $signer @signArgs $target $full
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Get-FileHash -LiteralPath $full -Algorithm SHA256 | Select-Object Algorithm,Hash,Path
Write-Output "允许生成的文件：$full；$target；$signer 及 Cargo 构建元数据。"
