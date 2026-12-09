# Only whitelisted source files; no logins, captures, .git, tools or build results.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root=(Resolve-Path "$PSScriptRoot/..").Path; $up="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
$zipPath="$root/docs/corresponding-source.zip"
$fs=[IO.File]::Open($zipPath,[IO.FileMode]::Create); $zip=[IO.Compression.ZipArchive]::new($fs,[IO.Compression.ZipArchiveMode]::Create)
function AddSource([string]$file){$rel=[IO.Path]::GetRelativePath($root,$file).Replace('\','/');[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,$rel,[IO.Compression.CompressionLevel]::Optimal)|Out-Null}
# These upstream test-only tails contain sample identifiers or long sample tickets.
# Retain the complete runtime implementation; refuse a changed layout rather than
# silently removing runtime code. The pinned upstream revision supplies the fixtures.
$fixtureTails=@('src/gym/grade/parse.rs','src/iportal/personal/parse.rs','src/lab/login/utils.rs','src/lab/schedule/parse.rs','src/xgxt/personal_info/parse.rs','src/cas/tfa.rs')
function AddVendorRust([string]$file){
 $rel=[IO.Path]::GetRelativePath($up,$file).Replace('\','/')
 if($rel -notin $fixtureTails){AddSource $file;return}
 $text=[IO.File]::ReadAllText($file);$marker='// Original offline school fixture tests omitted from the distributed source snapshot.'
 $m=[regex]::Match($text,'(?m)^#\[cfg\(test\)\]\r?\nmod tests \{')
 if($m.Success){$text=$text.Substring(0,$m.Index)+$marker+"`n"}elseif(!$text.TrimEnd().EndsWith($marker)){throw "Unexpected upstream fixture module: $rel"}
 $entry=$zip.CreateEntry("vendor/hnu_query/$rel",[IO.Compression.CompressionLevel]::Optimal);$stream=$entry.Open()
 try{$bytes=[Text.Encoding]::UTF8.GetBytes($text);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
try {
 $names='.gitignore','.gitattributes','LICENSE','README.md','package.json','package-lock.json','playwright.config.ts','tsconfig.json','vite.config.ts','index.html','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/tauri.conf.json','src-tauri/tauri.netflow-preview.conf.json'
 foreach($name in $names){AddSource "$root/$name"}
 foreach($dir in 'scripts','tests','src','src-tauri/src','src-tauri/capabilities','src-tauri/icons','docs'){
  Get-ChildItem -LiteralPath "$root/$dir" -Recurse -File | Where-Object {$_.Extension -in '.md','.ts','.tsx','.js','.jsx','.mjs','.json','.rs','.css','.ps1','.patch','.ico','.svg','.png' -and $_.FullName -notmatch '[\\/](\.browser-tmp|test-results|node_modules)[\\/]'} | ForEach-Object {AddSource $_.FullName}
 }
 foreach($name in 'Cargo.toml','Cargo.lock','LICENSE','build.rs','README.md','macros/Cargo.toml','docs/hdjw/time.md','docs/hdjw/building.md'){AddSource "$up/$name"}
 Get-ChildItem "$up/src","$up/macros/src" -Recurse -File -Filter '*.rs' | Where-Object {$_.FullName -notmatch '[\\/]test_data[\\/]'} | ForEach-Object {AddVendorRust $_.FullName}
 $zip.CreateEntry("vendor/hnu_query/.desktop-source-$rev-life7")|Out-Null
}finally{$zip.Dispose();$fs.Dispose()}
Write-Host "Bundled source: $zipPath"
