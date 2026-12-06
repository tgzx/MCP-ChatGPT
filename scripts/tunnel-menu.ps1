$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$engine = Join-Path $PSScriptRoot 'tunnel.ps1'
$profileDir = Join-Path $env:APPDATA 'tunnel-client'
$mainProfile = 'mcp-chatgpt-full-pc-dev'

function Select-Profile {
    $profiles = @()
    if (Test-Path -LiteralPath $profileDir -PathType Container) {
        $profiles = @(Get-ChildItem -LiteralPath $profileDir -File -Filter '*.yaml' |
            Where-Object { $_.BaseName -match '^[a-z0-9][a-z0-9-]{0,47}$' } |
            Sort-Object @{ Expression = { $_.BaseName -ne $mainProfile } }, BaseName |
            Select-Object -ExpandProperty BaseName)
    }
    if ($profiles.Count -eq 0) {
        Write-Host 'Nenhum perfil cadastrado. Use a opcao 1 para cadastrar um clone.'
        return
    }

    Write-Host ''
    for ($i = 0; $i -lt $profiles.Count; $i++) {
        $label = if ($profiles[$i] -eq $mainProfile) { 'PC Controller (principal)' } else { $profiles[$i] }
        Write-Host ('{0}. {1}' -f ($i + 1), $label)
    }
    Write-Host '0. Voltar'
    $answer = Read-Host 'Numero do perfil'
    if (-not $answer -or $answer.Trim() -eq '0') { return }
    $selection = 0
    if (-not [int]::TryParse($answer, [ref]$selection) -or $selection -lt 1 -or $selection -gt $profiles.Count) {
        Write-Host 'Perfil invalido. Escolha um dos numeros da lista.'
        return
    }
    return $profiles[$selection - 1]
}

function Open-Profile([string]$Name) {
    # The new terminal stays open for the runtime-key prompt and the tunnel output.
    Start-Process -FilePath $env:ComSpec -ArgumentList "/d /k .\tunnel-run.cmd $Name" -WorkingDirectory $repo -WindowStyle Normal
    Write-Host "Janela aberta para '$Name'. Informe a chave de runtime se o terminal pedir."
}

while ($true) {
    Write-Host ''
    Write-Host 'PC Controller - perfis e clones'
    Write-Host '1. Cadastrar um clone'
    Write-Host '2. Abrir um perfil'
    Write-Host '3. Consultar status'
    Write-Host '0. Sair'

    $answer = Read-Host 'Escolha uma opcao'
    if ($null -eq $answer) { return }
    try {
        switch ($answer.Trim()) {
            '0' { return }
            '1' {
                $name = ([string](Read-Host 'Nome curto (exemplo: eduard). Enter para voltar')).Trim().ToLowerInvariant()
                if (-not $name) { break }
                if ($name -eq $mainProfile) {
                    Write-Host 'Esse nome pertence ao PC Controller principal. Escolha um nome para o clone.'
                    break
                }
                if ($name -notmatch '^[a-z0-9][a-z0-9-]{0,47}$') {
                    Write-Host 'Use ate 48 letras, numeros ou hifens, com letra ou numero no inicio.'
                    break
                }
                if (Test-Path -LiteralPath (Join-Path $profileDir "$name.yaml")) {
                    Write-Host "O perfil '$name' ja existe. Use a opcao 2 para abri-lo."
                    break
                }
                Write-Host 'Encontre o ID em https://platform.openai.com/settings/organization/tunnels'
                $id = ([string](Read-Host 'ID do tunel. Enter para voltar')).Trim()
                if (-not $id) { break }
                & powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File $engine init $name -TunnelId $id | Out-Null
                if ($LASTEXITCODE -ne 0) { break }
                Write-Host "Perfil '$name' cadastrado."
                Write-Host 'Quando o status mostrar Pronto, use o mesmo ID em ChatGPT > Plugins > Adicionar servidor MCP > Tunel.'
                if ((Read-Host "Abrir '$name' agora? [s/N]") -match '^(s|sim)$') {
                    Open-Profile $name
                }
            }
            '2' {
                $name = Select-Profile
                if ($name) { Open-Profile $name }
            }
            '3' {
                $name = Select-Profile
                if ($name) {
                    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File $engine status $name
                }
            }
            default { Write-Host 'Escolha 1, 2, 3 ou 0.' }
        }
    } catch {
        Write-Host $_.Exception.Message
    }
}
