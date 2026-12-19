[CmdletBinding()]
param([switch]$DryRun,[string]$OutputPath,[string]$PluginSource)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $PluginSource) { $PluginSource=Join-Path (Split-Path -Parent $root) 'WeiHuda_PC_Plugins/evaluation' }
if (-not (Test-Path -LiteralPath (Join-Path $PluginSource 'Cargo.toml') -PathType Leaf)) {
 throw "Evaluation plugin source not found: $PluginSource. Clone WeiHuda_PC_Plugins next to this repository or pass -PluginSource."
}
$plugin=(Resolve-Path -LiteralPath $PluginSource).Path
$wasmTarget=Join-Path $root 'src-tauri/target'
$target=Join-Path $wasmTarget 'wasm32-unknown-unknown/release/weihuda_evaluation_plugin.wasm'
Push-Location -LiteralPath $plugin
try {
 cargo build --locked --release --target wasm32-unknown-unknown --target-dir $wasmTarget
 if ($LASTEXITCODE -ne 0) { throw 'Evaluation plugin Wasm build failed.' }
} finally { Pop-Location }
$signer=Join-Path $root 'src-tauri/target/release/plugin_sign.exe'
Push-Location (Join-Path $root 'src-tauri')
try { cargo build --locked --release --bin plugin_sign; if ($LASTEXITCODE -ne 0) { throw 'Plugin signer build failed.' } } finally { Pop-Location }
if ($DryRun) { & $signer $target; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Write-Output "允许生成的文件：src-tauri/target/wasm32-unknown-unknown/release/weihuda_evaluation_plugin.wasm；src-tauri/target/release/plugin_sign.exe 及 Cargo 构建元数据。不会生成 .whpkg。"; exit 0 }
if (-not $OutputPath) { $OutputPath=Join-Path $root 'release/plugin-packages/hnu-course-evaluation-1.0.1.whpkg' }
$full=[IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $full) { throw "输出文件已存在，拒绝覆盖：$full" }
New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($full)) | Out-Null
& $signer $target $full
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Get-FileHash -LiteralPath $full -Algorithm SHA256 | Select-Object Algorithm,Hash,Path
Write-Output "允许生成的文件：$full；src-tauri/target/wasm32-unknown-unknown/release/weihuda_evaluation_plugin.wasm；src-tauri/target/release/plugin_sign.exe 及 Cargo 构建元数据。"
