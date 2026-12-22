import sys


def main():
    v = " ".join(sys.argv[1:])
    if "{{" in v:
        raise ValueError("PASSED_ON_AS_TEXT " + v)
    print(v)
