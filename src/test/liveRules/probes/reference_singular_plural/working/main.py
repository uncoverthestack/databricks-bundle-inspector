import sys

if "{{" in sys.argv[1]:
    raise ValueError(f"received {sys.argv[1:]!r}")
print(f"received {sys.argv[1:]!r}")
