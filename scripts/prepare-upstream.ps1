# Verify or reconstruct upstream without resetting an existing checkout.
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$dir="$root/vendor/hnu_query"; $rev='7892da98ff37d57d941e0f47ad3ea0c97e6873b0'
if(Test-Path "$dir/.desktop-source-$rev-life8"){Write-Host 'Using included desktop query source.';return}
if(!(Test-Path "$dir/.git")){
 if(Test-Path $dir){throw 'Existing unrecognized vendor directory. Inspect it before continuing.'}
 git -c core.autocrlf=false clone --no-checkout https://github.com/qnxg/hnu_query.git $dir; if($LASTEXITCODE){throw 'Cannot download upstream'}
 git -C $dir checkout --detach $rev; if($LASTEXITCODE){throw 'Cannot checkout pinned revision'}
}
$commit=git -C $dir rev-parse HEAD; if($LASTEXITCODE -or $commit -ne $rev){throw 'Unexpected upstream version'}
# Start after the most recent recognizable patch (later patches can overlap earlier
# ones). Never reset an existing checkout, and check each forward application first.
$patches=@("$root/scripts/hnu-query-desktop.patch","$root/scripts/hnu-query-life.patch","$root/scripts/hnu-query-field.patch","$root/scripts/hnu-query-statement.patch","$root/scripts/hnu-query-summary.patch","$root/scripts/hnu-query-electric-once.patch","$root/scripts/hnu-query-hdjw-access.patch","$root/scripts/hnu-query-gym-ticket.patch")
$start=0
for($i=$patches.Count-1;$i -ge 0;$i--){
 git -C $dir apply --ignore-space-change --reverse --check $patches[$i] 2>$null
 if($LASTEXITCODE -eq 0){$start=$i+1;break}
}
for($i=$start;$i -lt $patches.Count;$i++){
 git -C $dir apply --ignore-space-change --check $patches[$i]; if($LASTEXITCODE){throw 'Vendor checkout differs. Refusing to overwrite local changes.'}
 git -C $dir apply --ignore-space-change $patches[$i]; if($LASTEXITCODE){throw 'Patch failed'}
}
Write-Host 'Desktop query patches are present.'