﻿# Installation d'AXHUB : Worker Cloudflare (site + bot Discord intégré).
# Lancer depuis le dossier worker :  powershell -ExecutionPolicy Bypass -File .\setup.ps1
# Les tokens sont saisis masqués et ne sont envoyés qu'à Cloudflare (secrets du Worker).

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$repo = 'exiozz/vault-data'

function Ask-Secret($label) {
  $s = Read-Host -AsSecureString $label
  $p = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  if (-not $p.Trim()) { throw "$label : valeur vide" }
  return $p.Trim()
}
function Ask($label) {
  $v = (Read-Host $label).Trim()
  if (-not $v) { throw "$label : valeur vide" }
  return $v
}
function Step($t) { Write-Host "`n== $t" -ForegroundColor Green }

Step 'Connexion Cloudflare'
# `wrangler whoami` renvoie 0 même sans connexion : on lit sa sortie.
$who = npx wrangler whoami 2>&1 | Out-String
if ($who -match 'not authenticated' -or $LASTEXITCODE -ne 0) {
  npx wrangler login
  $who = npx wrangler whoami 2>&1 | Out-String
  if ($who -match 'not authenticated') { throw 'Connexion Cloudflare échouée' }
}
Write-Host '  connecté à Cloudflare'

Step 'Valeurs'
$gh = Ask-Secret 'Token GitHub (vault-data, Contents read/write)'
try {
  Invoke-RestMethod "https://api.github.com/repos/$repo" -Headers @{ Authorization = "Bearer $gh"; 'User-Agent' = 'matrix-vault' } | Out-Null
  Write-Host '  token GitHub OK'
} catch { throw "Le token GitHub n'a pas accès à $repo" }

$dt = Ask-Secret 'Token du bot Discord (Developer Portal > Bot > Reset Token)'
try {
  $me = Invoke-RestMethod 'https://discord.com/api/v10/users/@me' -Headers @{ Authorization = "Bot $dt" }
  Write-Host "  bot OK : $($me.username)"
} catch { throw 'Token du bot Discord invalide' }
$app = Invoke-RestMethod 'https://discord.com/api/v10/applications/@me' -Headers @{ Authorization = "Bot $dt" }
Write-Host "  application : $($app.id) (clé publique récupérée automatiquement)"
$owners = Ask 'Ton ID Discord (plusieurs : séparés par des virgules)'
$seed = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })

Step 'Déploiement du Worker'
$out = npx wrangler deploy 2>&1 | Out-String
Write-Host $out
$url = ([regex]'https://[\w.-]+\.workers\.dev').Match($out).Value
if (-not $url) { throw 'URL du Worker introuvable dans la sortie de deploy' }

Step 'Secrets du Worker'
foreach ($pair in @(@('GH_TOKEN', $gh), @('SEED', $seed), @('DISCORD_TOKEN', $dt), @('DISCORD_PUBLIC_KEY', $app.verify_key), @('DISCORD_APP_ID', $app.id), @('OWNER_IDS', $owners))) {
  $pair[1] | npx wrangler secret put $pair[0] | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Échec du secret $($pair[0])" }
  Write-Host "  $($pair[0]) enregistré"
}

Step 'Bot Discord (dans le Worker)'
Start-Sleep -Seconds 5  # le temps que les secrets soient pris en compte
$h = @{ Authorization = "Bot $dt"; 'Content-Type' = 'application/json' }
# Discord vérifie l'adresse en l'appelant (PING signé) : le Worker doit déjà avoir la clé publique.
Invoke-RestMethod -Method Patch 'https://discord.com/api/v10/applications/@me' -Headers $h -Body (@{ interactions_endpoint_url = "$url/api/discord" } | ConvertTo-Json) | Out-Null
Write-Host "  commandes slash reliées à $url/api/discord"
$cmds = '[{"name":"code","description":"Code d''accès actuel au site"},{"name":"stats","description":"Nombre de fichiers et volume stocké"},{"name":"remove","description":"Supprimer un fichier par son ID (copié sur le site)","options":[{"type":4,"name":"id","description":"ID du fichier","required":true}]},{"name":"aide","description":"À quoi sert ce bot"}]'
Invoke-RestMethod -Method Put "https://discord.com/api/v10/applications/$($app.id)/commands" -Headers $h -Body ([Text.Encoding]::UTF8.GetBytes($cmds)) | Out-Null
Write-Host '  /code, /stats, /remove, /aide enregistrées'
Write-Host "  invite le bot sur un serveur où tu es (pour les MP) : https://discord.com/oauth2/authorize?client_id=$($app.id)&scope=bot+applications.commands&permissions=0"
Write-Host '  le code arrive en MP à chaque :00 et :30 (heure pleine et demi-heure)'

Step 'Site'
Set-Content -Encoding utf8 ..\docs\config.js "// URL du Cloudflare Worker (affichée par ``npx wrangler deploy``)`nwindow.VAULT_API = '$url';"
git -C .. add docs/config.js
git -C .. commit -q -m "config: URL du Worker"
git -C .. push -q
Write-Host '  config.js mis à jour et poussé (le site se met à jour en ~1 min)'

Write-Host "`nTerminé. Si tu avais l'ancien bot Python chez un hébergeur, ARRÊTE-LE : il enverrait encore les anciens codes."
