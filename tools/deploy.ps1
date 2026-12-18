<#
.SYNOPSIS
    Builds the site and uploads it to simply.com over FTPS.

.DESCRIPTION
    -Target live  -> https://kniksen.no                      (FTP folder "public_html", environment Production)
    -Target new   -> the retired test site https://new.kniksen.no: refused. It shares kniksen.no's IIS worker
                     process, which can run only one in-process .NET app, so starting it there takes kniksen.no down.

    1. dotnet publish (self-contained win-x86) into artifacts\publish-<target>.
    2. Puts app_offline.htm on the server: IIS stops the app and shows a "back soon" page.
    3. Uploads the files that changed since the last deploy to that target (artifacts\deployed-<target>.json),
       and deletes files that are no longer part of the build.
    4. With -Database: uploads that SQLite file as App_Data\kniksen.sqlite. Only for the first deploy (or a restore):
       it refuses to replace a database already on the server unless -ReplaceDatabase is given.
    5. Removes app_offline.htm (the app starts, and rewrites the public data from the database) and checks the site.

    The public JSON (wwwroot\data) is never uploaded: the server writes it from its own database.

    FTP password: from the environment variable KNIKSEN_FTP_PASSWORD (user: KNIKSEN_FTP_USER, default kniksen.no).

.EXAMPLE
    pwsh tools/deploy.ps1 -Target live -DryRun
    pwsh tools/deploy.ps1 -Target live
#>
param(
    [Parameter(Mandatory)][ValidateSet('new', 'live')][string]$Target,
    [string]$Database,
    [switch]$ReplaceDatabase,
    [switch]$SkipBuild,
    [switch]$DryRun     # build and show what would be uploaded, without connecting to the server
)
$ErrorActionPreference = 'Stop'
if ($Target -eq 'new' -and -not $DryRun) {
    throw 'new.kniksen.no shares the IIS worker process with kniksen.no, and only one in-process .NET app can run in it: deploying there takes kniksen.no down (503). Test locally instead (README, Development).'
}
$root = Split-Path $PSScriptRoot -Parent
$site = @{
    new  = @{ Folder = 'new';         Environment = 'Staging';    Url = 'https://new.kniksen.no' }
    live = @{ Folder = 'public_html'; Environment = 'Production'; Url = 'https://kniksen.no' }
}[$Target]
$ftp = 'ftp://ftp.simply.com'
$user = if ($env:KNIKSEN_FTP_USER) { $env:KNIKSEN_FTP_USER } else { 'kniksen.no' }
if (-not $env:KNIKSEN_FTP_PASSWORD -and -not $DryRun) { throw 'Set the FTP password in the environment variable KNIKSEN_FTP_PASSWORD first (see README, Deployment).' }

# curl.exe ships with Windows. Credentials go in through stdin, not on the command line.
function Invoke-Ftp([string[]]$Arguments) {
    $config = 'user = "{0}:{1}"' -f $user, ($env:KNIKSEN_FTP_PASSWORD -replace '\\', '\\' -replace '"', '\"')
    $output = $config | & curl.exe -K - --ssl-reqd --silent --show-error --ftp-create-dirs @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw "FTP failed (curl exit $LASTEXITCODE): $output" }
    $output
}
function Send-Files([string[]]$Relative, [string]$From) {
    # One curl call per batch: the connection is reused between files.
    for ($i = 0; $i -lt $Relative.Count; $i += 40) {
        $batch = $Relative[$i..([Math]::Min($i + 39, $Relative.Count - 1))]
        $arguments = foreach ($r in $batch) { '-T'; (Join-Path $From $r); "$ftp/$($site.Folder)/$($r -replace '\\', '/')" }
        Invoke-Ftp $arguments | Out-Null
        Write-Host ("  uploaded {0}/{1}" -f [Math]::Min($i + 40, $Relative.Count), $Relative.Count)
    }
}
function Test-RemoteFile([string]$Path) {
    try { $listing = Invoke-Ftp @('--list-only', "$ftp/$($site.Folder)/$(Split-Path $Path -Parent)/".Replace('\', '/')) }
    catch { return $false }   # the folder doesn't exist
    return [bool]($listing | Where-Object { $_ -eq (Split-Path $Path -Leaf) })
}

# 1. Build
$publish = Join-Path $root "artifacts\publish-$Target"
if (-not $SkipBuild) {
    Write-Host "Building for $($site.Url) ($($site.Environment)) ..."
    if (Test-Path $publish) { Remove-Item $publish -Recurse -Force }
    dotnet publish (Join-Path $root 'api') -c Release "-p:EnvironmentName=$($site.Environment)" -o $publish -v quiet
    if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }
}
$files = Get-ChildItem $publish -Recurse -File |
    ForEach-Object { $_.FullName.Substring($publish.Length + 1) } |
    Where-Object { $_ -notlike 'wwwroot\data\*' -and $_ -notlike 'App_Data\*' }
$hashes = @{}
foreach ($f in $files) { $hashes[$f] = (Get-FileHash (Join-Path $publish $f) -Algorithm SHA256).Hash }

$manifestPath = Join-Path $root "artifacts\deployed-$Target.json"
$previous = @{}
if (Test-Path $manifestPath) { (Get-Content $manifestPath -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $previous[$_.Name] = $_.Value } }
$changed = @($files | Where-Object { $previous[$_] -ne $hashes[$_] })
$removed = @($previous.Keys | Where-Object { -not $hashes.ContainsKey($_) })

$databaseCopy = $null
if ($Database) {
    if (-not $DryRun -and (Test-RemoteFile 'App_Data\kniksen.sqlite') -and -not $ReplaceDatabase) {
        throw "There is already a database on $($site.Url). Add -ReplaceDatabase to overwrite it (its changes will be lost)."
    }
    # A clean single-file copy (no -wal/-shm), even if the local database is open.
    $databaseCopy = Join-Path $root 'artifacts\upload.sqlite'
    Remove-Item $databaseCopy -ErrorAction SilentlyContinue
    node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'copy-db.mjs') $Database $databaseCopy
    if ($LASTEXITCODE -ne 0) { throw 'Could not copy the database' }
}

Write-Host "$($changed.Count) changed files, $($removed.Count) to delete$(if ($Database) { ', and the database' })."
if (-not $changed.Count -and -not $removed.Count -and -not $Database) { Write-Host 'Nothing to deploy.'; return }
if ($DryRun) {
    $changed | Select-Object -First 15 | ForEach-Object { Write-Host "  upload $_" }
    if ($changed.Count -gt 15) { Write-Host "  ... and $($changed.Count - 15) more" }
    $removed | ForEach-Object { Write-Host "  delete $_" }
    if ($databaseCopy) { Remove-Item $databaseCopy -ErrorAction SilentlyContinue }
    Write-Host "Dry run: nothing was sent to $($site.Url)."
    return
}

# 2. Take the app offline (IIS shows app_offline.htm and releases the app's files)
Invoke-Ftp @('-T', (Join-Path $PSScriptRoot 'app_offline.htm'), "$ftp/$($site.Folder)/app_offline.htm") | Out-Null
Start-Sleep -Seconds 3
try {
    # 3. Upload and clean up
    if ($changed.Count) { Send-Files $changed $publish }
    foreach ($r in $removed) { Invoke-Ftp @('-Q', "*DELE $($site.Folder)/$($r -replace '\\', '/')", "$ftp/") | Out-Null }

    # 4. Database
    if ($databaseCopy) {
        foreach ($leftover in 'kniksen.sqlite-wal', 'kniksen.sqlite-shm') {
            Invoke-Ftp @('-Q', "*DELE $($site.Folder)/App_Data/$leftover", "$ftp/") | Out-Null
        }
        Invoke-Ftp @('-T', $databaseCopy, "$ftp/$($site.Folder)/App_Data/kniksen.sqlite") | Out-Null
        Write-Host '  uploaded the database'
    }
    $merged = @{}; foreach ($f in $files) { $merged[$f] = $hashes[$f] }
    New-Item (Split-Path $manifestPath) -ItemType Directory -Force | Out-Null
    $merged | ConvertTo-Json | Set-Content $manifestPath
}
finally {
    # 5. Back online
    Invoke-Ftp @('-Q', "*DELE $($site.Folder)/app_offline.htm", "$ftp/") | Out-Null
    if ($databaseCopy) { Remove-Item $databaseCopy -ErrorAction SilentlyContinue }
}

Write-Host 'Checking the site ...'
Start-Sleep -Seconds 2
$failed = $false
foreach ($check in @(@{ Path = '/'; Status = 200 }, @{ Path = '/data/index.json'; Status = 200 }, @{ Path = '/api/session'; Status = 204 }, @{ Path = '/Slager.aspx?id=11'; Status = 301 })) {
    $status = & curl.exe -s -o NUL -w '%{http_code}' --max-time 60 "$($site.Url)$($check.Path)"
    $ok = $status -eq [string]$check.Status
    if (-not $ok) { $failed = $true }
    Write-Host ("  {0} {1,-20} {2}" -f $(if ($ok) { 'ok  ' } else { 'FAIL' }), $check.Path, $status)
}
if ($failed) { Write-Warning "Something is wrong. Startup errors are logged in $($site.Folder)/App_Data/logs on the server." }
else { Write-Host "Deployed to $($site.Url)." }
