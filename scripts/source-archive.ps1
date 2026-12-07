# Only whitelisted source files; no logins, captures, .git, tools or build results.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root=(Resolve-Path "$PSScriptRoot/..").Path; $up="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
$zipPath="$root/docs/corresponding-source.zip"
$fs=[IO.File]::Open($zipPath,[IO.FileMode]::Create); $zip=[IO.Compression.ZipArchive]::new($fs,[IO.Compression.ZipArchiveMode]::Create)
function AddSource([string]$file){$rel=[IO.Path]::GetRelativePath($root,$file).Replace('\','/');[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,$rel,[IO.Compression.CompressionLevel]::Optimal)|Out-Null}
try {
 $names='.gitignore','.gitattributes','LICENSE','AGENTS.md','README.md','package.json','package-lock.json','playwright.config.ts','tsconfig.json','vite.config.ts','index.html','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/tauri.conf.json'
 foreach($name in $names){AddSource "$root/$name"}
 foreach($dir in 'scripts','tests','src','src-tauri/src','src-tauri/capabilities','src-tauri/icons','docs'){
  Get-ChildItem -LiteralPath "$root/$dir" -Recurse -File | Where-Object {$_.Extension -in '.md','.ts','.tsx','.js','.jsx','.mjs','.json','.rs','.css','.ps1','.patch','.ico','.svg','.png' -and $_.FullName -notmatch '[\\/](\.browser-tmp|test-results|node_modules)[\\/]'} | ForEach-Object {AddSource $_.FullName}
 }
 foreach($name in 'Cargo.toml','Cargo.lock','LICENSE','build.rs','README.md','macros/Cargo.toml','docs/hdjw/time.md','docs/hdjw/building.md'){AddSource "$up/$name"}
 Get-ChildItem "$up/src","$up/macros/src" -Recurse -File -Filter '*.rs' | Where-Object {$_.FullName -notmatch '[\\/]test_data[\\/]'} | ForEach-Object {AddSource $_.FullName}
 $zip.CreateEntry("vendor/hnu_query/.desktop-source-$rev")|Out-Null
}finally{$zip.Dispose();$fs.Dispose()}
Write-Host "Bundled source: $zipPath"
