"""Fonctions partagées avec le Worker (worker/src/core.js). Toute modif se fait des deux côtés."""
import base64
import hashlib
import hmac
import time

WINDOW = 30 * 60  # durée de vie d'un code (s)
CODE_LEN = 30
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!#$%&+=?@^"  # 66 symboles


def code_for(seed: str, window: int) -> str:
    """Code d'accès d'une fenêtre de 30 min : HMAC-SHA512, tirage sans biais (octets < 198 = 3 × 66)."""
    out, ctr = [], 0
    while len(out) < CODE_LEN:
        msg = f"pw2:{window}" if ctr == 0 else f"pw2:{window}:{ctr}"
        for b in hmac.new(seed.encode(), msg.encode(), hashlib.sha512).digest():
            if b < 198 and len(out) < CODE_LEN:
                out.append(ALPHABET[b % 66])
        ctr += 1
    return "".join(out)


def current_code(seed: str, now: float = None):
    """(code, secondes restantes avant la rotation)."""
    now = int(time.time() if now is None else now)
    return code_for(seed, now // WINDOW), WINDOW - (now % WINDOW)


def _b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def admin_token(seed: str, ttl: int = 300) -> str:
    """Jeton admin accepté par le Worker (supprimer un fichier, lister). Même format que sign(env, 'admin', ttl)."""
    exp = int(time.time()) + ttl
    sig = hmac.new(seed.encode(), f"admin:{exp}".encode(), hashlib.sha256).digest()
    return f"{exp}.{_b64url(sig)}"


def format_size(n: float) -> str:
    units = ["o", "Ko", "Mo", "Go", "To"]
    i = 0
    while n >= 1024 and i < len(units) - 1:
        n /= 1024
        i += 1
    return f"{n:.1f} {units[i]}" if i and n < 10 else f"{n:.0f} {units[i]}"


# Niveaux et durées : mêmes clés que worker/src/accounts.js (les limites réelles viennent du Worker).
TIERS = {
    "basique": {"label": "Basique"},
    "pro": {"label": "Pro"},
    "ultime": {"label": "Ultime"},
}
DURATIONS = {
    "1j": {"label": "1 jour"},
    "7j": {"label": "1 semaine"},
    "30j": {"label": "1 mois"},
    "vie": {"label": "à vie"},
}


def tier_desc(t) -> str:
    """Résumé d'un niveau à partir de ses limites (envoyées par le Worker)."""
    if not t:
        return ""
    osint = "recherches OSINT illimitées" if t.get("osint") is None else f"{t['osint']} recherches OSINT/jour"
    tools = "tous les outils OSINT" if t.get("tools") is None else f"{t['tools']} outils OSINT"
    return f"{format_size(t['quota'])} de fichiers · {osint} · {tools} · chat"
