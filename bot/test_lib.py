"""python test_lib.py : vérifie que le bot calcule les mêmes codes que le Worker."""
from lib import ALPHABET, code_for, current_code

assert len(ALPHABET) == 66 and len(set(ALPHABET)) == 66
assert code_for("test", 12345) == "zyAqEAc!c=Y=A6y&!wYwJrR3?qq!rR"  # vecteur commun avec worker/src/core.js
code, left = current_code("x", now=1800 * 10 + 100)
assert len(code) == 30 and left == 1700
print("ok : codes identiques au Worker")
