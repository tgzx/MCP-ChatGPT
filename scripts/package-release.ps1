param([switch]$Create,[string]$OutputPath)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
# A source package is assembled from an explicit allowlist, not from the local runtime folder.
$manifest=@('package.json','package-lock.json','README.md','TUNNEL_SETUP.md','.gitignore','doctor.cmd','install-deps.cmd','run-mcp.cmd','tunnel-doctor.cmd','tunnel-init.cmd','tunnel-menu.cmd','tunnel-run.cmd','tunnel-status.cmd','tunnel-supervise.cmd')
function Get-SafeSourceFiles([string]$dir){
    $entry=Get-Item -LiteralPath $dir -Force
    if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Link em diretorio fonte: $dir"}
    foreach($file in [IO.Directory]::EnumerateFiles($dir)){ $file }
    foreach($sub in [IO.Directory]::EnumerateDirectories($dir)){
        if([IO.Path]::GetFileName($sub) -in @('node_modules','browser-profiles','logs','screenshots','work','tmp','.git')){continue}
        Get-SafeSourceFiles $sub
    }
}
foreach($folder in @('src','scripts','tests','docs')){
    $dir=Join-Path $root $folder
    $files=Get-SafeSourceFiles $dir
    foreach($file in $files){
        $ext=[IO.Path]::GetExtension($file).ToLowerInvariant()
        if($ext -notin @('.mjs','.ps1','.md') -and $file -ne (Join-Path $root 'tests\fixtures\f7-catalog-baseline.json')){continue}
        $relative=$file.Substring($root.Length+1)
        if($relative -match '(^|[\\/])(?:node_modules|browser-profiles|logs|screenshots|work|tmp|\.git)([\\/]|$)'){continue}
        $item=Get-Item -LiteralPath $file -Force
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Link no pacote: $relative"}
        $manifest+=$relative
    }
}
$manifest=$manifest|Sort-Object -Unique
foreach($relative in $manifest){
    if(-not (Test-Path -LiteralPath (Join-Path $root $relative) -PathType Leaf)){throw "Arquivo ausente: $relative"}
}
$manifest
if(-not $Create){Write-Output 'Dry-run: nenhum pacote criado; settings locais e binario do tunnel excluidos.';return}
if(-not $OutputPath){throw 'Informe -OutputPath explicitamente.'}
$destination=[IO.Path]::GetFullPath($OutputPath)
if(Test-Path -LiteralPath $destination){throw 'Destino ja existe; nao sobrescrever.'}
$stage=Join-Path ([IO.Path]::GetTempPath()) ('mcp-release-'+[guid]::NewGuid().ToString('N'))
try{
    New-Item -ItemType Directory -Path $stage | Out-Null
    foreach($relative in $manifest){
        $target=Join-Path $stage $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force|Out-Null
        Copy-Item -LiteralPath (Join-Path $root $relative) -Destination $target
    }
    # Explicitly omit config/settings.json. loadConfig uses its safe defaults if absent.
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $destination -ErrorAction Stop
    Get-Item -LiteralPath $destination | Select-Object FullName,Length
}finally{if(Test-Path -LiteralPath $stage){Remove-Item -LiteralPath $stage -Recurse -Force}}
