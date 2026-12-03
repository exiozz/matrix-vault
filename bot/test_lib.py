"""python test_lib.py : vérifie que le jeton admin a le format attendu par le Worker."""
from lib import admin_token

t = admin_token("test")
exp, sig = t.split(".")
assert exp.isdigit() and len(sig) == 43
print("ok : jeton admin au bon format")
