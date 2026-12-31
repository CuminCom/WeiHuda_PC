[CmdletBinding()]
param(
    [string]$ExePath,
    [string]$OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$workspace = Split-Path -Parent $PSScriptRoot
$exeName = 'WeiHuda_PC-netflow-preview-r101.exe'
$releaseDirectory = Join-Path $workspace 'release/netflow-preview-r101'
if (!$ExePath) { $ExePath = Join-Path $releaseDirectory $exeName }
if (!$OutputPath) { $OutputPath = Join-Path $releaseDirectory 'WeiHuda_PC-netflow-preview-r101-portable.zip' }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$exe = Get-Item -LiteralPath $ExePath
if ($exe.PSIsContainer -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The preview executable must be a regular file.'
}

# Use only the installed distribution files for the two locked packages.
$lock = Get-Content -LiteralPath (Join-Path $workspace 'package-lock.json') -Raw | ConvertFrom-Json -AsHashtable
$nodeModules = Get-Item -LiteralPath (Join-Path $workspace 'node_modules')
if (!$nodeModules.PSIsContainer -or ($nodeModules.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The dependency directory must be a regular directory.'
}
$commonFiles = @('index.js', 'index.mjs', 'index.d.ts', 'cli.js', 'package.json', 'LICENSE',
    'NOTICE', 'README.md', 'ThirdPartyNotices.txt')
$packageRoots = @{
    'playwright' = $commonFiles + @('lib', 'types', 'test.js', 'test.mjs', 'test.d.ts')
    'playwright-core' = $commonFiles + @('lib', 'types', 'bin', 'browsers.json')
}
$entries = [Collections.Generic.SortedDictionary[string, string]]::new([StringComparer]::Ordinal)
$entries.Add($exeName, $exe.FullName)

function Add-DistributionPath([IO.FileSystemInfo]$Item, [string]$EntryPath) {
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Dependency contains a symbolic link or reparse point: $EntryPath"
    }
    if ($Item.Name -match '^(?:\.|node_modules$|user-data|profiles?$|recordings?$|credentials?$|secrets?$)' -or
        $Item.Name -match '\.(?:log|har|pem|pfx|key)$') {
        throw "Unexpected data in dependency: $EntryPath"
    }
    if ($Item.PSIsContainer) {
        foreach ($child in Get-ChildItem -LiteralPath $Item.FullName -Force) {
            Add-DistributionPath $child "$EntryPath/$($child.Name)"
        }
    } else {
        $entries.Add($EntryPath, $Item.FullName)
    }
}

foreach ($name in $packageRoots.Keys) {
    $dependencyPath = "node_modules/$name"
    $dependency = Get-Item -LiteralPath (Join-Path $workspace $dependencyPath)
    if (!$dependency.PSIsContainer -or ($dependency.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Dependency must be a regular directory: $dependencyPath"
    }
    foreach ($relative in $packageRoots[$name]) {
        Add-DistributionPath (Get-Item -LiteralPath (Join-Path $dependency.FullName $relative)) "$dependencyPath/$relative"
    }
    $manifest = Get-Content -LiteralPath $entries["$dependencyPath/package.json"] -Raw | ConvertFrom-Json -AsHashtable
    $lockedVersion = $lock.packages[$dependencyPath].version
    if (!$lockedVersion -or $manifest.name -cne $name -or $manifest.version -cne $lockedVersion) {
        throw "Installed dependency differs from package-lock.json: $dependencyPath"
    }
}

# Stable entry order and timestamp keep repeated packages deterministic.
$stamp = [DateTimeOffset]::new(1980, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
$stream = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew)
try {
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($item in $entries.GetEnumerator()) {
            $entry = $archive.CreateEntry($item.Key, [IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = $stamp
            $inputFile = [IO.File]::OpenRead($item.Value)
            try {
                $entryStream = $entry.Open()
                try {
                    $inputFile.CopyTo($entryStream)
                } finally {
                    $entryStream.Dispose()
                }
            } finally {
                $inputFile.Dispose()
            }
        }
    } finally {
        $archive.Dispose()
    }
} finally {
    $stream.Dispose()
}

$check = [IO.Compression.ZipFile]::OpenRead($OutputPath)
try {
    if ($check.Entries.Count -ne $entries.Count) { throw 'Unexpected archive entry count.' }
    foreach ($item in $entries.GetEnumerator()) {
        $entry = $check.GetEntry($item.Key)
        if (!$entry -or $entry.Length -ne [IO.FileInfo]::new($item.Value).Length) {
            throw "Missing or incomplete archive entry: $($item.Key)"
        }
    }
    $embeddedExe = $check.GetEntry($exeName).Open()
    try {
        if ((Get-FileHash -InputStream $embeddedExe).Hash -cne (Get-FileHash -LiteralPath $exe.FullName).Hash) {
            throw 'Archived executable hash mismatch.'
        }
    } finally {
        $embeddedExe.Dispose()
    }
} finally {
    $check.Dispose()
}

Get-Item -LiteralPath $OutputPath | Select-Object FullName, Length
