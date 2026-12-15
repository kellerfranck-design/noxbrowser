# SPDX-License-Identifier: MPL-2.0
# Lance NoxBrowser en mode développement : couche nox/ appliquée, outils et caches isolés dans _work\,
# recopie à chaud des fichiers nox/ modifiés.
#   dev.ps1                  session normale
#   dev.ps1 -ResetDevProfile repart d'un profil de dev neuf (teste les valeurs par défaut NoxBrowser)
# Arrêt : fermer la fenêtre du navigateur de dev (les serveurs Vite et la surveillance s'arrêtent).
param([switch]$ResetDevProfile)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $root '_work'
$deno = Join-Path $work 'tools\deno\deno.exe'
if (-not (Test-Path $deno)) { throw "Deno introuvable : $deno (voir STATE.md, section Environnement)." }

& (Join-Path $PSScriptRoot 'fetch-upstream.ps1')
& (Join-Path $PSScriptRoot 'apply-nox.ps1') -ResetDevProfile:$ResetDevProfile

$env:DENO_DIR = Join-Path $work 'deno-cache'
$env:DENO_NO_UPDATE_CHECK = '1'
$env:PATH = "$(Split-Path $deno);$env:PATH"
# Runtime verrouillé et vérifié par SHA-256 (plutôt que la dernière build debug)
$env:FLOORP_DEV_RUNTIME_DISTRIBUTION = 'release'

$watch = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'watch-nox.ps1') -WindowStyle Hidden -PassThru
Push-Location (Join-Path $root 'upstream\floorp')
try {
    if (-not (Test-Path 'node_modules\fflate')) { & $deno install }
    & $deno task feles-build dev
} finally {
    Pop-Location
    if ($watch -and -not $watch.HasExited) { Stop-Process -Id $watch.Id -ErrorAction SilentlyContinue }
}
