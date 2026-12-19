$ErrorActionPreference = 'Stop'

$root = (Resolve-Path "$PSScriptRoot/..").Path
Push-Location $root
try {
  . "$PSScriptRoot/build-env.ps1"

  $npmCommand = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { 'npm.cmd' } else { 'npm' }
  $cargoCommand = if (Get-Command cargo.exe -ErrorAction SilentlyContinue) { 'cargo.exe' } else { 'cargo' }

  function Invoke-CheckStep {
    param(
      [Parameter(Mandatory = $true)][string]$Name,
      [Parameter(Mandatory = $true)][scriptblock]$Command
    )

    Write-Host "`n==> $Name" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) {
      throw "检查失败：$Name（退出码 $LASTEXITCODE）"
    }
  }

  Invoke-CheckStep '前端生产构建' { & $npmCommand run build }
  Invoke-CheckStep 'Node 单元测试' {
    & node --experimental-strip-types --test `
      src/queryMemory.test.mjs `
      src/ui/diagnostics.test.mjs `
      src/services/services.test.mjs `
      src/services/fitnessScore.test.mjs `
      src/planner/tests/model.test.mjs
  }
  Invoke-CheckStep '课表组件测试' { & node --test src/planner/tests/component.test.mjs }
  Invoke-CheckStep '校园网离线浏览器回归' { & node --test src/services/campus-network.test.mjs }
  Invoke-CheckStep '服务浏览器测试' { & node src/services/services.browser.mjs }
  Invoke-CheckStep '发布脚本测试' { & node --test scripts/installer-release.test.mjs }
  Invoke-CheckStep '生成 Tauri 所需源码归档' { & pwsh -NoProfile -File $PSScriptRoot/source-archive.ps1 }
  Invoke-CheckStep 'Rust 单元测试' {
    & $cargoCommand test --locked --release --manifest-path src-tauri/Cargo.toml
  }

  Write-Host "`n所有质量门禁通过。" -ForegroundColor Green
}
finally {
  Pop-Location
}
