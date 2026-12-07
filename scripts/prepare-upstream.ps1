# Verify or reconstruct upstream without resetting an existing checkout.
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$dir="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
if(Test-Path "$dir/.desktop-source-$rev-life2"){Write-Host 'Using included desktop query source.';return}
if(!(Test-Path "$dir/.git")){
 if(Test-Path $dir){throw 'Existing unrecognized vendor directory. Inspect it before continuing.'}
 git -c core.autocrlf=false clone --no-checkout https://github.com/qnxg/hnu_query.git $dir; if($LASTEXITCODE){throw 'Cannot download upstream'}
 git -C $dir checkout --detach $rev; if($LASTEXITCODE){throw 'Cannot checkout pinned revision'}
}
$commit=git -C $dir rev-parse HEAD; if($LASTEXITCODE -or $commit -ne $rev){throw 'Unexpected upstream version'}
# The second patch is incremental. An already patched v0.1.1 checkout can upgrade
# without resetting or replacing any local files. Always check before writing.
$patches=@("$root/scripts/hnu-query-desktop.patch","$root/scripts/hnu-query-life.patch")
$last=$patches[-1]
git -C $dir apply --reverse --check $last 2>$null
if($LASTEXITCODE -eq 0){Write-Host 'Campus life update is present.';return}
foreach($patch in $patches){
 git -C $dir apply --reverse --check $patch 2>$null
 if($LASTEXITCODE -eq 0){continue}
 git -C $dir apply --check $patch; if($LASTEXITCODE){throw 'Vendor checkout differs. Refusing to overwrite local changes.'}
 git -C $dir apply $patch; if($LASTEXITCODE){throw 'Patch failed'}
}