﻿# Installation de World Intelligence : Worker Cloudflare + variables du bot (bot/.env) pour ton hébergeur.
# Lancer depuis le dossier worker :  powershell -ExecutionPolicy Bypass -File .\setup.ps1
# Les tokens sont saisis masqués ; seuls Cloudflare et bot/.env (ignoré par git) les reçoivent.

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
$owners = Ask 'Ton ID Discord (plusieurs : séparés par des virgules)'
$seed = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
# VAULT_KEY : créée une seule fois. Si le Worker en a déjà une, on n'y touche surtout pas (fichiers illisibles sinon).
$hasVaultKey = (npx wrangler secret list 2>$null | Out-String) -match 'VAULT_KEY'
$vaultKey = -join ((1..32) | ForEach-Object { '{0:x2}' -f [System.Security.Cryptography.RandomNumberGenerator]::GetInt32(256) })

Step 'Déploiement du Worker'
$out = npx wrangler deploy 2>&1 | Out-String
Write-Host $out
$url = ([regex]'https://[\w.-]+\.workers\.dev').Match($out).Value
if (-not $url) { throw 'URL du Worker introuvable dans la sortie de deploy' }

Step 'Secrets du Worker'
foreach ($pair in @(@('GH_TOKEN', $gh), @('SEED', $seed))) {
  $pair[1] | npx wrangler secret put $pair[0] | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Échec du secret $($pair[0])" }
  Write-Host "  $($pair[0]) enregistré"
}
if (-not $hasVaultKey) {
  $vaultKey | npx wrangler secret put VAULT_KEY | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Échec du secret VAULT_KEY' }
  Set-Content -Encoding ascii ..\VAULT_KEY-a-garder.txt "VAULT_KEY=$vaultKey"
  Write-Host '  VAULT_KEY créée : copie dans VAULT_KEY-a-garder.txt. Range-la en lieu sûr hors du PC, puis supprime le fichier.' -ForegroundColor Yellow
} else { Write-Host '  VAULT_KEY déjà présente : conservée' }

Step 'Site'
Set-Content -Encoding utf8 ..\docs\config.js "// URL du Cloudflare Worker (affichée par ``npx wrangler deploy``)`nwindow.VAULT_API = '$url';"
git -C .. add docs/config.js
git -C .. commit -q -m "config: URL du Worker"
git -C .. push -q
Write-Host '  config.js mis à jour et poussé (le site se met à jour en ~1 min)'

Step 'Bot (pour ton hébergeur)'
$envText = @"
DISCORD_TOKEN=$dt
SEED=$seed
WORKER_URL=$url
OWNER_IDS=$owners
SITE_URL=https://exiozz.github.io/matrix-vault/
"@
$envPath = Join-Path (Resolve-Path ..\bot) '.env'
$envText | Set-Content -Encoding ascii $envPath
Write-Host "  $envPath créé (ignoré par git : ne le partage pas, il contient le token du bot)"
Write-Host "`nÀ recopier dans les variables d'environnement de ton hébergeur :" -ForegroundColor Yellow
Write-Host $envText
Write-Host "Démarrage du bot : python bot/bot.py   (dépendances : pip install -r bot/requirements.txt)"
Write-Host "`nLa SEED a changé : redémarre le bot avec ces valeurs, sinon ses codes ne seront pas acceptés."
