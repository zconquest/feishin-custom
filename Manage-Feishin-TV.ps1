[CmdletBinding()]
param(
    [ValidateSet('Install', 'Restart', 'Status', 'Remove', 'Serve')]
    [string]$Action = 'Status'
)

$ErrorActionPreference = 'Stop'
$taskName = 'Feishin TV'
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$hostFile = Join-Path $PSScriptRoot 'tv-server.mjs'

if ($Action -eq 'Serve') {
    & $node $hostFile --interface 'Wi-Fi' --port 9180 --navidrome-port 4533 --supervised
    exit $LASTEXITCODE
}

$task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($task -and ($task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notlike "*`"$PSCommandPath`"*")) {
    throw "A different scheduled task already uses '$taskName'."
}

function Stop-FeishinTvTask {
    Stop-ScheduledTask -InputObject $task
    $deadline = (Get-Date).AddSeconds(10)
    do {
        Start-Sleep -Milliseconds 250
        $running = (Get-ScheduledTask -TaskName $taskName -TaskPath '\').State -eq 'Running'
        $listening = Get-NetTCPConnection -State Listen -LocalPort 9180 -ErrorAction SilentlyContinue
        if (-not $running -and -not $listening) { return }
    } while ((Get-Date) -lt $deadline)
    throw 'Feishin TV did not release port 9180 after stopping.'
}

switch ($Action) {
    'Install' {
        if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or
            -not (Test-Path -LiteralPath $hostFile -PathType Leaf) -or
            -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'web\index.html') -PathType Leaf)) {
            throw 'Feishin TV is missing its Node runtime or web build.'
        }
        if (-not $task) {
            $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
            $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Action Serve"
            $start = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $PSScriptRoot
            $logon = New-ScheduledTaskTrigger -AtLogOn -User $user
            $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
            $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
                -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
                -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
            $task = Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $start `
                -Trigger $logon -Principal $principal -Settings $settings `
                -Description 'Run the home Wi-Fi Feishin web player and word-level lyric lookup at sign-in.'
        }
        if ($task.State -ne 'Running') {
            Start-ScheduledTask -InputObject $task
        }
    }
    'Restart' {
        if (-not $task) { throw 'Install Feishin TV before restarting it.' }
        if ($task.State -eq 'Running') {
            Stop-FeishinTvTask
        }
        Start-ScheduledTask -InputObject $task
    }
    'Remove' {
        if ($task) {
            if ($task.State -eq 'Running') {
                Stop-FeishinTvTask
            }
            Unregister-ScheduledTask -InputObject $task -Confirm:$false
        }
    }
    'Status' {
        if (-not $task) {
            'The Feishin TV startup task is absent.'
            break
        }
        $task | Select-Object TaskName, State
        $listener = Get-NetTCPConnection -State Listen -LocalPort 9180 -ErrorAction SilentlyContinue
        foreach ($connection in $listener) {
            "http://$($connection.LocalAddress):9180/"
        }
    }
}
