# SPDX-License-Identifier: MPL-2.0
# Récupère (ou vérifie) le code source Floorp verrouillé dans upstream.lock.json.
# Usage : powershell -ExecutionPolicy Bypass -File scripts\fetch-upstream.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$lock = Get-Content (Join-Path $root 'upstream.lock.json') -Raw | ConvertFrom-Json
$dest = Join-Path $root 'upstream\floorp'

if (-not (Test-Path (Join-Path $dest '.git'))) {
    if ($lock.upstream.tag) {
        git -c core.longpaths=true clone --depth 1 --branch $lock.upstream.tag --single-branch $lock.upstream.repository $dest
    } else {
        # NB-06 : commit non étiqueté, récupéré par son empreinte
        git -c core.longpaths=true init $dest
        git -C $dest remote add origin $lock.upstream.repository
        git -C $dest fetch --depth 1 origin $lock.upstream.commit
        git -C $dest -c advice.detachedHead=false checkout FETCH_HEAD
    }
}

$head = (git -C $dest rev-parse HEAD).Trim()
if ($head -ne $lock.upstream.commit) {
    throw "upstream/floorp est sur $head, attendu $($lock.upstream.commit) ($($lock.upstream.version))."
}
$dirty = git -C $dest status --porcelain
if ($dirty) { Write-Warning "upstream/floorp contient des modifications locales :`n$dirty" }
Write-Host "OK : Floorp $($lock.upstream.version) @ $head"
