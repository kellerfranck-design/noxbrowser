# SPDX-License-Identifier: MPL-2.0
# Applique (ou retire) la couche NoxBrowser (nox/) sur upstream/floorp et sur son runtime de dev.
#   apply-nox.ps1                 applique tout (idempotent)
#   apply-nox.ps1 -Revert         retire tout et restaure les fichiers d'origine
#   apply-nox.ps1 -ResetDevProfile  supprime aussi le profil de dev (pour tester les valeurs par défaut)
# Ne touche jamais au Floorp installé ni au profil personnel.
param([switch]$Revert, [switch]$ResetDevProfile)
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 transforme toute sortie d'erreur d'un exécutable en erreur
# fatale sous « Stop », même redirigée : les appels git dont l'échec est attendu passent par ici.
function Invoke-GitQuiet { $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & git @args 2>$null | Out-Null } finally { $ErrorActionPreference = $old } }
$root     = Split-Path -Parent $PSScriptRoot
$nox      = Join-Path $root 'nox'
$up       = Join-Path $root 'upstream\floorp'
$runtime  = Join-Path $up '_dist\bin\floorp'
$backup   = Join-Path $up '_dist\nox-backup'
$features = Join-Path $up 'browser-features\chrome\common'
$exclude  = Join-Path $up '.git\info\exclude'
$manifest = Join-Path $runtime 'browser\chrome.manifest'
$manifestLine = 'manifest noxbrowser/noxbrowser.manifest'

function Write-Step($m) { Write-Host "[nox] $m" }

# Fichiers du runtime remplacés par NoxBrowser (sauvegardés une fois avant remplacement)
$brandingDir = 'browser\chrome\browser\content\branding'
$iconMap = @{
  "$brandingDir\icon16.png" = 'noxbrowser-16.png';  "$brandingDir\icon32.png" = 'noxbrowser-32.png'
  "$brandingDir\icon48.png" = 'noxbrowser-48.png';  "$brandingDir\icon64.png" = 'noxbrowser-64.png'
  "$brandingDir\icon128.png" = 'noxbrowser-128.png'; "$brandingDir\about-logo.png" = 'noxbrowser-128.png'
  "$brandingDir\about-logo@2x.png" = 'noxbrowser-256.png'; "$brandingDir\about-logo.svg" = 'noxbrowser.svg'
  "$brandingDir\about.png" = 'noxbrowser-256.png'
}
$runtimeFiles = @(Get-ChildItem (Join-Path $nox 'runtime') -Recurse -File | ForEach-Object { $_.FullName.Substring((Join-Path $nox 'runtime').Length + 1) }) + $iconMap.Keys

$hasRuntime = Test-Path (Join-Path $runtime 'application.ini')

if ($Revert) {
  if ($hasRuntime) {
    foreach ($rel in $runtimeFiles) {
      $dst = Join-Path $runtime $rel; $bak = Join-Path $backup $rel
      if (Test-Path $bak) { Copy-Item $bak $dst -Force } elseif (Test-Path $dst) { Remove-Item $dst -Force }
    }
    $nb = Join-Path $runtime 'browser\noxbrowser'; if (Test-Path $nb) { Remove-Item $nb -Recurse -Force }
    if (Test-Path $manifest) { (Get-Content $manifest) | Where-Object { $_ -ne $manifestLine } | Set-Content $manifest -Encoding ascii }
    Write-Step "runtime restauré"
  }
  Get-ChildItem (Join-Path $nox 'features') -Directory | ForEach-Object {
    $d = Join-Path $features $_.Name; if (Test-Path $d) { Remove-Item $d -Recurse -Force }
  }
  $rules = Get-Content (Join-Path $nox 'i18n-rename.json') -Raw | ConvertFrom-Json
  $paths = @($rules.files) + @($rules.htmlTitles) + @($rules.literals | ForEach-Object { $_.files })
  # « ** » au sens de rename_i18n.py (zéro dossier ou plus) : mode glob de git
  $paths = $paths | ForEach-Object { if ($_ -like '*`*`**') { ":(glob)$_" } else { $_ } }
  $ovr = Join-Path $nox 'upstream-overrides'
  if (Test-Path $ovr) {
    foreach ($rel in (Get-ChildItem $ovr -Recurse -File | ForEach-Object { $_.FullName.Substring($ovr.Length + 1).Replace([char]92,'/') })) {
      Invoke-GitQuiet -C $up ls-files --error-unmatch -- $rel
      if ($LASTEXITCODE -eq 0) { $paths += $rel } else { Remove-Item (Join-Path $up $rel) -Force -ErrorAction SilentlyContinue }
    }
  }
  foreach ($patch in (Get-ChildItem (Join-Path $nox 'patches') -Filter *.patch -ErrorAction SilentlyContinue)) {
    $paths += (Select-String -Path $patch.FullName -Pattern '^\+\+\+ b/(.+)$' | ForEach-Object { $_.Matches[0].Groups[1].Value })
  }
  Invoke-GitQuiet -C $up checkout -- $paths
  Write-Step "fonctions et textes NoxBrowser retirés de upstream/floorp"
  return
}

# 1. Fonctions d'interface NoxBrowser -> browser-features/chrome/common/<nom> (ignorées par git amont)
Get-ChildItem (Join-Path $nox 'features') -Directory | ForEach-Object {
  $dst = Join-Path $features $_.Name
  robocopy $_.FullName $dst /MIR /NJH /NJS /NFL /NDL /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copie de la fonction $($_.Name) échouée ($LASTEXITCODE)" }
  $line = "/browser-features/chrome/common/$($_.Name)/"
  if (-not (Select-String -Path $exclude -SimpleMatch $line -Quiet)) { Add-Content $exclude $line }
  Write-Step "fonction $($_.Name) copiée"
}

# 2. Fichiers amont remplacés tels quels (logos des pages internes) : nox/upstream-overrides -> upstream/floorp
$ovr = Join-Path $nox 'upstream-overrides'
if (Test-Path $ovr) {
  robocopy $ovr $up /E /NJH /NJS /NFL /NDL /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copie de upstream-overrides échouée ($LASTEXITCODE)" }
  Write-Step "logos des pages internes remplacés"
}

# 2b. Patchs amont courts (nox/patches/*.patch), appliqués par git apply ; refusés s'ils ne s'appliquent plus proprement.
# NB-05c : plusieurs patchs touchent les mêmes fichiers (0001 puis 0004) : vérifier chaque patch seul en sens inverse
# échouait dès le deuxième lancement. Les fichiers visés par les patchs sont donc remis à l'état amont épinglé
# (git checkout, seulement ces fichiers suivis), puis tous les patchs sont réappliqués dans l'ordre.
$patches = @(Get-ChildItem (Join-Path $nox 'patches') -Filter *.patch -ErrorAction SilentlyContinue | Sort-Object Name)
$touched = @($patches | ForEach-Object { Select-String -Path $_.FullName -Pattern '^\+\+\+ b/(.+)$' | ForEach-Object { $_.Matches[0].Groups[1].Value.Trim() } } | Sort-Object -Unique)
if ($touched.Count) {
  git -C $up checkout -- @touched
  if ($LASTEXITCODE -ne 0) { throw "remise à l'état amont des fichiers patchés échouée" }
}
foreach ($patch in $patches) {
  git -C $up apply --check $patch.FullName
  if ($LASTEXITCODE -ne 0) { throw "le patch $($patch.Name) ne s'applique plus sur cette version amont : à mettre à jour" }
  git -C $up apply $patch.FullName
  Write-Step "patch $($patch.Name) appliqué"
}

# 3. Textes : Floorp -> NoxBrowser (règles dans nox/i18n-rename.json)
python -I (Join-Path $nox 'tools\rename_i18n.py') $root

# 4. Runtime de dev : marque, icônes, préférences, NoxHub
if (-not $hasRuntime) {
  Write-Warning "Runtime absent ($runtime) : lancez une première fois scripts\dev.ps1, puis relancez-le pour appliquer la marque."
} else {
  # Sauvegarde des fichiers d'origine, une seule fois. Un fichier identique à la version NoxBrowser
  # n'est pas un original (déjà appliqué) : il n'est pas sauvegardé et sera simplement supprimé au retrait.
  foreach ($rel in $runtimeFiles) {
    $dst = Join-Path $runtime $rel; $bak = Join-Path $backup $rel
    $src = if ($iconMap.ContainsKey($rel)) { Join-Path $nox "brand\icons\$($iconMap[$rel])" } else { Join-Path $nox "runtime\$rel" }
    if ((Test-Path $dst) -and -not (Test-Path $bak) -and
        (Get-FileHash $dst).Hash -ne (Get-FileHash $src).Hash) {
      New-Item -ItemType Directory -Force (Split-Path $bak) | Out-Null
      Copy-Item $dst $bak
    }
  }
  robocopy (Join-Path $nox 'runtime') $runtime /E /NJH /NJS /NFL /NDL /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copie du runtime échouée ($LASTEXITCODE)" }
  $iconsDst = Join-Path $runtime 'browser\noxbrowser\content\icons'
  robocopy (Join-Path $nox 'brand\icons') $iconsDst /MIR /NJH /NJS /NFL /NDL /NP | Out-Null
  foreach ($k in $iconMap.Keys) { Copy-Item (Join-Path $nox "brand\icons\$($iconMap[$k])") (Join-Path $runtime $k) -Force }
  if (-not (Select-String -Path $manifest -SimpleMatch $manifestLine -Quiet)) { Add-Content $manifest $manifestLine -Encoding ascii }
  Write-Step "runtime : marque NoxBrowser, icônes, préférences et NoxHub appliqués"
}

if ($ResetDevProfile) {
  $prof = Join-Path $up '_dist\profile\test'
  if ((Test-Path $prof) -and $prof.StartsWith($root)) { Remove-Item $prof -Recurse -Force; Write-Step "profil de dev réinitialisé" }
}
