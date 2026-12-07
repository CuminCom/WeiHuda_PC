$root=(Resolve-Path "$PSScriptRoot/..").Path
if(Test-Path "$root/.tools/cargo/bin/cargo.exe") {
 $env:CARGO_HOME="$root/.tools/cargo"; $env:RUSTUP_HOME="$root/.tools/rustup"; $env:PATH="$env:CARGO_HOME/bin;$env:PATH"
}
$env:CARGO_TARGET_DIR="$root/src-tauri/target"
