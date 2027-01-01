[CmdletBinding()]
param([string]$OutputPath, [switch]$IncludeOfflineEvaluationPreviewAssets,[switch]$IncludeEvaluationStagePreviewAssets,[switch]$IncludeEvaluationSubmitPreviewAssets,[switch]$IncludeEnrollmentPreviewAssets)
# Only whitelisted source files; no logins, captures, .git, tools or build results.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root=(Resolve-Path "$PSScriptRoot/..").Path; $up="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
$zipPath=if([string]::IsNullOrWhiteSpace($OutputPath)){"$root/docs/corresponding-source.zip"}else{[IO.Path]::GetFullPath($OutputPath)}
$fs=[IO.File]::Open($zipPath,[IO.FileMode]::Create); $zip=[IO.Compression.ZipArchive]::new($fs,[IO.Compression.ZipArchiveMode]::Create)
$excludedRelativeRoots=@(
 'artifacts/evaluation-sample',
 'artifacts/course-enrollment-observer',
 'artifacts/captures',
 'artifacts/personal-captures',
 'src/enrollment',
 'docs/ENROLLMENT-REDACTION.md',
 'captures',
 'personal-captures'
)
# Never bundle generated output, even when it contains a file extension allowed below.
$excludedDirectoryNames=@(
 'target','node_modules','dist','build','out','obj','bin','release','coverage',
 '.next','.nuxt','.svelte-kit','.turbo','.cache','.vite',
 'test-results','playwright-report','evaluation-sample','captures','personal-capture','personal-captures'
)
# Keep sensitive-file exclusions explicit and independent of the directory filters.
$excludedFilePattern='(?i)(^|/)(?:[^/]*?(?:evaluation-sample|personal-capture|capture|private[-_.]?key|signing[-_.]?key|release[-_.]?key|credential|secret|\.dpapi|\.p12|\.pfx|\.pem|\.key|\.keystore)(?:[^/]*)?)$'
function TestSourceArchiveExcluded([string]$relativePath){
 $path=$relativePath.Replace('\','/').TrimStart('/')
 if($excludedRelativeRoots | Where-Object {$path -eq $_.TrimEnd('/') -or $path.StartsWith($_.TrimEnd('/')+'/',[StringComparison]::OrdinalIgnoreCase)}){return $true}
 $segments=$path.Split('/')
 if($segments | Where-Object {($excludedDirectoryNames -contains $_) -and !($_ -eq 'bin' -and $path -match '(?i)(^|/)src-tauri/src/bin(/|$)')}){return $true}
 # This exact, tracked Rust module is the implementation, not stored credentials.
 if($path -ceq 'src-tauri/src/credentials.rs'){return $false}
 return $path -match $excludedFilePattern
}
function AddSource([string]$file){$rel=[IO.Path]::GetRelativePath($root,$file).Replace('\','/');if(TestSourceArchiveExcluded $rel){throw "Refusing to archive excluded sensitive path: $rel"};[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,$rel,[IO.Compression.CompressionLevel]::Optimal)|Out-Null}
# These upstream test-only tails contain sample identifiers or long sample tickets.
# Retain the complete runtime implementation; refuse a changed layout rather than
# silently removing runtime code. The pinned upstream revision supplies the fixtures.
$fixtureTails=@('src/gym/grade/parse.rs','src/iportal/personal/parse.rs','src/lab/login/utils.rs','src/lab/schedule/parse.rs','src/xgxt/personal_info/parse.rs','src/cas/tfa.rs')
function AddVendorRust([string]$file){
 $rel=[IO.Path]::GetRelativePath($up,$file).Replace('\','/')
 if(TestSourceArchiveExcluded ('vendor/hnu_query/'+$rel)){throw "Refusing to archive excluded sensitive path: vendor/hnu_query/$rel"}
 if($rel -notin $fixtureTails){AddSource $file;return}
 $text=[IO.File]::ReadAllText($file);$marker='// Original offline school fixture tests omitted from the distributed source snapshot.'
 $m=[regex]::Match($text,'(?m)^#\[cfg\(test\)\]\r?\nmod tests \{')
 if($m.Success){$text=$text.Substring(0,$m.Index)+$marker+"`n"}elseif(!$text.TrimEnd().EndsWith($marker)){throw "Unexpected upstream fixture module: $rel"}
 $entry=$zip.CreateEntry("vendor/hnu_query/$rel",[IO.Compression.CompressionLevel]::Optimal);$stream=$entry.Open()
 try{$bytes=[Text.Encoding]::UTF8.GetBytes($text);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
try {
 $names='.gitignore','.gitattributes','LICENSE','README.md','package.json','package-lock.json','playwright.config.ts','tsconfig.json','vite.config.ts','index.html','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/tauri.conf.json','src-tauri/tauri.netflow-preview.conf.json','src-tauri/tauri.evaluation-readonly-preview.conf.json','src-tauri/tauri.evaluation-stage-preview.conf.json'
 foreach($name in $names){AddSource "$root/$name"}
 AddSource "$root/src-tauri/tauri.plugin-directory-preview.conf.json"
 if ($IncludeOfflineEvaluationPreviewAssets) {
  # These are the two signed distribution artifacts, not a directory of local inputs.
  foreach($name in 'plugin-catalog.json','hnu-course-evaluation-1.0.0.whpkg') {
   AddSource "$root/src-tauri/plugin-offline-preview/$name"
  }
 }
 if ($IncludeEvaluationStagePreviewAssets) {
  # Include only the stage preview's signed, freshly generated package and catalog.
  foreach($name in 'plugin-catalog.json','hnu-course-evaluation-1.0.4.whpkg') {
   AddSource "$root/src-tauri/plugin-evaluation-stage-preview/$name"
  }
 }
 if ($IncludeEvaluationSubmitPreviewAssets) {
  AddSource "$root/src-tauri/tauri.evaluation-submit-preview.conf.json"
  foreach($name in 'plugin-catalog.json','hnu-course-evaluation-1.0.0.whpkg') {
   AddSource "$root/src-tauri/plugin-evaluation-submit-preview/$name"
  }
 }
 if($IncludeEnrollmentPreviewAssets){
  foreach($name in 'courses.json','prepare-catalog.mjs','smoke.mjs','package-r101.ps1','tauri.plugin-preview.json','README.md'){
   AddSource "$root/enrollment-preview/$name"
  }
 }
 foreach($name in 'live-school.cjs','live-school.test.cjs','live-navigation.cjs','live-navigation.test.cjs'){
  AddSource "$root/enrollment-preview/$name"
 }
 foreach($dir in 'scripts','tests','src','src-tauri/src','src-tauri/capabilities','src-tauri/icons','docs'){
  if(!(Test-Path -LiteralPath "$root/$dir")){continue}
  Get-ChildItem -LiteralPath "$root/$dir" -Recurse -File | Where-Object {$_.Extension -in '.md','.ts','.tsx','.js','.jsx','.mjs','.json','.rs','.css','.ps1','.patch','.toml','.lock','.ico','.svg','.png','.wat' -and !(TestSourceArchiveExcluded ([IO.Path]::GetRelativePath($root,$_.FullName)))} | ForEach-Object {AddSource $_.FullName}
 }
 foreach($name in 'Cargo.toml','Cargo.lock','LICENSE','build.rs','README.md','macros/Cargo.toml','docs/hdjw/time.md','docs/hdjw/building.md'){AddSource "$up/$name"}
 Get-ChildItem "$up/src","$up/macros/src" -Recurse -File -Filter '*.rs' | Where-Object {!(TestSourceArchiveExcluded ([IO.Path]::GetRelativePath($root,$_.FullName))) -and $_.FullName -notmatch '[\\/]test_data[\\/]'} | ForEach-Object {AddVendorRust $_.FullName}
 $zip.CreateEntry("vendor/hnu_query/.desktop-source-$rev-life8")|Out-Null
}finally{$zip.Dispose();$fs.Dispose()}
Write-Host "Bundled source: $zipPath"
