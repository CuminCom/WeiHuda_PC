# Verify or reconstruct upstream without resetting an existing checkout.
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$dir="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
if(Test-Path "$dir/.desktop-source-$rev"){Write-Host 'Using included desktop query source.';return}
if(!(Test-Path "$dir/.git")){
 if(Test-Path $dir){throw 'Existing unrecognized vendor directory. Inspect it before continuing.'}
 git -c core.autocrlf=false clone --no-checkout https://github.com/qnxg/hnu_query.git $dir; if($LASTEXITCODE){throw 'Cannot download upstream'}
 git -C $dir checkout --detach $rev; if($LASTEXITCODE){throw 'Cannot checkout pinned revision'}
}
$commit=git -C $dir rev-parse HEAD; if($LASTEXITCODE -or $commit -ne $rev){throw 'Unexpected upstream version'}
$patch="$root/scripts/hnu-query-desktop.patch"
git -C $dir apply --reverse --check $patch 2>$null; if($LASTEXITCODE -eq 0){Write-Host 'Verified: patch already applied.';return}
git -C $dir apply --check $patch; if($LASTEXITCODE){throw 'Existing checkout differs. Refusing to overwrite local changes.'}
git -C $dir apply $patch; if($LASTEXITCODE){throw 'Patch failed'}
