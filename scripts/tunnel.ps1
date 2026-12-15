param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init', 'doctor', 'run', 'status', 'supervise')]
    [string]$Action,

    [Parameter(Position = 1)]
    [string]$ProfileName = 'mcp-chatgpt-full-pc-dev',

    [string]$TunnelId
)

$ErrorActionPreference = 'Stop'
$defaultProfile = 'mcp-chatgpt-full-pc-dev'
$tunnelIdPattern = 'tunnel_(?:[a-z0-9]{4}_)?[a-z0-9]{32}'
$repo = Split-Path -Parent $PSScriptRoot
$client = Join-Path $repo 'tunnel-client.exe'

function Get-TunnelId([string]$Path) {
    $content = [IO.File]::ReadAllText($Path)
    $match = [regex]::Match($content, '(?im)^[ \t]+tunnel_id:[ \t]*["'']?(' + $tunnelIdPattern + ')(?=[ \t\r"'']|$)')
    if ($match.Success) { return $match.Groups[1].Value.ToLowerInvariant() }
    return ''
}

function Read-RuntimeKey {
    $secureKey = Read-Host 'Runtime API key da OpenAI' -AsSecureString
    $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer)
        $secureKey.Dispose()
    }
}

try {
    $ProfileName = $ProfileName.Trim().ToLowerInvariant()
    if ($ProfileName -notmatch '^[a-z0-9][a-z0-9-]{0,47}$' -or $ProfileName -match '^(con|prn|aux|nul|com[0-9]|lpt[0-9])$') {
        throw 'Nome de perfil invalido. Use ate 48 letras, numeros ou hifens, com letra ou numero no inicio.'
    }
    if ($Action -ne 'init' -and $PSBoundParameters.ContainsKey('TunnelId')) {
        throw 'O parametro -TunnelId se aplica ao comando init.'
    }

    $profileDir = Join-Path $env:APPDATA 'tunnel-client'
    $profileFile = Join-Path $profileDir "$ProfileName.yaml"
    $stateDir = Join-Path $env:LOCALAPPDATA 'MCP-ChatGPT\tunnels'
    $healthFile = Join-Path $stateDir "$ProfileName.url"
    Set-Location -LiteralPath $repo
    if ($Action -ne 'status' -and -not (Test-Path -LiteralPath $client -PathType Leaf)) {
        throw "tunnel-client.exe ausente em $repo. Confira TUNNEL_SETUP.md."
    }

    if ($Action -eq 'init') {
        if (Test-Path -LiteralPath $profileFile) {
            throw "O perfil '$ProfileName' ja existe em $profileFile."
        }
        if (-not $TunnelId) { $TunnelId = Read-Host "Tunnel ID de $ProfileName" }
        $TunnelId = $TunnelId.Trim().ToLowerInvariant()
        if ($TunnelId -notmatch ('^' + $tunnelIdPattern + '$')) {
            throw 'Tunnel ID invalido. Confira o ID em Tunnels na OpenAI Platform.'
        }
        if (Test-Path -LiteralPath $profileDir) {
            foreach ($existing in Get-ChildItem -LiteralPath $profileDir -File -Filter '*.yaml') {
                if ((Get-TunnelId $existing.FullName) -eq $TunnelId) {
                    throw "Esse Tunnel ID ja esta configurado no perfil '$($existing.BaseName)'."
                }
            }
        }

        $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source.Replace('\', '/')
        $app = (Join-Path $repo 'src/app.mjs').Replace('\', '/')
        $instance = if ($ProfileName -eq $defaultProfile) { '' } else { $ProfileName }
        $mcpCommand = '"{0}" "{1}" --instance={2}' -f $node, $app, $instance
        # Windows PowerShell uses legacy argument passing for native executables.
        if ($PSVersionTable.PSEdition -eq 'Desktop') { $mcpCommand = $mcpCommand.Replace('"', '\"') }
        & $client init --sample sample_mcp_stdio_local --profile-dir $profileDir --profile $ProfileName --tunnel-id $TunnelId --health-listen-addr '127.0.0.1:0' --mcp-command $mcpCommand
        exit $LASTEXITCODE
    }

    if (-not (Test-Path -LiteralPath $profileFile -PathType Leaf)) {
        throw "Perfil '$ProfileName' ausente. Use tunnel-init.cmd $ProfileName."
    }
    $profileTunnelId = Get-TunnelId $profileFile
    if (-not $profileTunnelId) { throw "Tunnel ID invalido no perfil '$ProfileName'." }
    $lockFile = Join-Path $stateDir "$profileTunnelId.lock"

    if ($Action -eq 'status') {
        if (-not (Test-Path -LiteralPath $healthFile -PathType Leaf) -or -not (Test-Path -LiteralPath $lockFile -PathType Leaf)) {
            throw "Sem URL de saude para '$ProfileName'. O cliente pode estar iniciando ou parado."
        }
        $inactiveLock = $null
        try {
            $inactiveLock = [IO.File]::Open($lockFile, 'Open', 'ReadWrite', 'None')
        } catch [IO.IOException] {
            # The running launcher holds the lock for the lifetime of tunnel-client.
        }
        if ($inactiveLock) {
            $inactiveLock.Dispose()
            throw "Cliente '$ProfileName' parado."
        }
        $healthUrl = [IO.File]::ReadAllText($healthFile).TrimEnd().TrimEnd('/')
        if ($healthUrl -notmatch '^http://127\.0\.0\.1:\d{1,5}$') {
            throw "URL de saude invalida para '$ProfileName'."
        }
        $response = Invoke-WebRequest -UseBasicParsing -Uri "$healthUrl/readyz" -TimeoutSec 3 -MaximumRedirection 0
        if ($response.StatusCode -ne 200) { throw "O cliente '$ProfileName' ainda nao esta pronto." }
        Write-Output "Pronto: $ProfileName ($healthUrl/ui)"
        exit 0
    }

    $previousKey = [Environment]::GetEnvironmentVariable('CONTROL_PLANE_API_KEY', 'Process')
    $runLock = $null
    $ownsHealthFile = $false
    try {
        if ($Action -in @('run', 'supervise')) {
            [IO.Directory]::CreateDirectory($stateDir) | Out-Null
            try {
                $runLock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None')
            } catch [IO.IOException] {
                throw "Este Tunnel ID ja esta em uso neste PC ou o arquivo de controle esta inacessivel."
            }
            if ($Action -eq 'supervise') {
                # A surviving client may outlive a launcher that was terminated externally.
                # Refuse a second copy even if the former launcher released its lock.
                $running = Get-CimInstance Win32_Process -Filter "Name = 'tunnel-client.exe'"
                foreach ($process in $running) {
                    if (-not $process.CommandLine -or $process.CommandLine -like "*$profileTunnelId*" -or
                            $process.CommandLine -like "*$ProfileName.yaml*") {
                        throw 'Existe um cliente possivelmente associado a este perfil. Encerre a sessão anterior antes de supervisionar.'
                    }
                }
            }
            [IO.File]::Delete($healthFile)
            $ownsHealthFile = $true
        }
        if (-not $previousKey) {
            $runtimeKey = Read-RuntimeKey
            if ([string]::IsNullOrWhiteSpace($runtimeKey)) { throw 'Runtime API key vazia.' }
            [Environment]::SetEnvironmentVariable('CONTROL_PLANE_API_KEY', $runtimeKey, 'Process')
            $runtimeKey = $null
        }

        if ($Action -eq 'doctor') {
            & $client doctor --profile-file $profileFile --control-plane.tunnel-id $profileTunnelId --explain
        } elseif ($Action -eq 'supervise') {
            $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
            & $node (Join-Path $PSScriptRoot 'tunnel-supervise.mjs') $ProfileName $profileFile $profileTunnelId $healthFile $PID
        } else {
            & $client run --profile-file $profileFile --control-plane.tunnel-id $profileTunnelId --health.url-file $healthFile
        }
        $clientExit = $LASTEXITCODE
    } finally {
        [Environment]::SetEnvironmentVariable('CONTROL_PLANE_API_KEY', $previousKey, 'Process')
        if ($runLock) {
            try {
                if ($ownsHealthFile) { [IO.File]::Delete($healthFile) }
            } finally {
                $runLock.Dispose()
            }
        }
    }
    exit $clientExit
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
