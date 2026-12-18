<#
.SYNOPSIS
  Dumps the legacy Access database (kniksen2.mdb) to a raw JSON file.

.DESCRIPTION
  Step 1 of the migration: mdb -> raw JSON (this script) -> SQLite (migrate.mjs).
  Requires the Microsoft Access Database Engine (ACE OLE DB 12.0 or 16.0),
  which ships with Office. Run from 64-bit PowerShell if Office is 64-bit.

.EXAMPLE
  pwsh tools/export-mdb.ps1 -Mdb C:\Users\me\Downloads\kniksen2.mdb -Out data/legacy.json
#>
param(
    [Parameter(Mandatory)] [string] $Mdb,
    [Parameter(Mandatory)] [string] $Out
)
$ErrorActionPreference = 'Stop'

$installed = (New-Object System.Data.OleDb.OleDbEnumerator).GetElements() | ForEach-Object { $_.SOURCES_NAME }
$provider = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0') | Where-Object { $_ -in $installed } | Select-Object -First 1
if (-not $provider) { throw 'Microsoft ACE OLE DB provider not found (install the Access Database Engine).' }

$cn = New-Object System.Data.OleDb.OleDbConnection "Provider=$provider;Data Source=$((Resolve-Path $Mdb).Path);Mode=Read"
$cn.Open()
try {
    function Read-Rows([string] $sql, [scriptblock] $map) {
        $cmd = $cn.CreateCommand()
        $cmd.CommandText = $sql
        $r = $cmd.ExecuteReader()
        $rows = [System.Collections.Generic.List[object]]::new()
        while ($r.Read()) { $rows.Add((& $map $r)) }
        $r.Close()
        , $rows
    }
    function Get-Str($v) { if ($v -is [DBNull]) { $null } else { [string]$v } }

    $data = [ordered]@{
        source     = (Split-Path $Mdb -Leaf)
        exportedAt = (Get-Date).ToString('o')
        players    = Read-Rows 'SELECT slager_id, fornavn, etternavn, nick, status_id FROM tbl_slager ORDER BY slager_id' {
            param($r) [ordered]@{ id = [int]$r['slager_id']; firstName = Get-Str $r['fornavn']; lastName = Get-Str $r['etternavn']; nick = Get-Str $r['nick']; status = [int]$r['status_id'] }
        }
        sessions   = Read-Rows 'SELECT slagning_id, dato, status_id, summary FROM tbl_slagning ORDER BY slagning_id' {
            param($r) [ordered]@{ id = [int]$r['slagning_id']; date = ([datetime]$r['dato']).ToString('yyyy-MM-dd'); status = [int]$r['status_id']; summary = Get-Str $r['summary'] }
        }
        series     = Read-Rows 'SELECT tier_id, slagning_id, slager_id, poengsum, status_id FROM tbl_tier ORDER BY tier_id' {
            param($r) [ordered]@{ id = [int]$r['tier_id']; sessionId = [int]$r['slagning_id']; playerId = [int]$r['slager_id']; score = [int]$r['poengsum']; status = [int]$r['status_id'] }
        }
    }
}
finally { $cn.Close() }

$dir = Split-Path $Out -Parent
if ($dir) { New-Item -ItemType Directory -Force $dir | Out-Null }
$data | ConvertTo-Json -Depth 4 -Compress | Set-Content -Path $Out -Encoding utf8NoBOM
Write-Host "Exported $($data.players.Count) players, $($data.sessions.Count) sessions, $($data.series.Count) series -> $Out"
