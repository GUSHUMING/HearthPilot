function Install-LushiGuestFile([string]$Source,[string]$Destination) {
    $hash=(Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    $exists=[IO.File]::Exists($Destination)
    if ($exists -and (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -eq $hash) { return }
    $stage="$Destination.$([guid]::NewGuid()).tmp"
    $backup="$stage.previous"
    try {
        # A VMware read-only share can propagate its read-only attribute via Copy-Item.
        [IO.File]::WriteAllBytes($stage,[IO.File]::ReadAllBytes($Source))
        if ((Get-FileHash -LiteralPath $stage -Algorithm SHA256).Hash -ne $hash) { throw 'Guest file verification failed.' }
        if ($exists) {
            $item=Get-Item -LiteralPath $Destination -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected linked destination.' }
            if ($item.IsReadOnly) { $item.IsReadOnly=$false }
            [IO.File]::Replace($stage,$Destination,$backup)
            [IO.File]::Delete($backup)
        } else { [IO.File]::Move($stage,$Destination) }
    } finally {
        if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
    }
}
