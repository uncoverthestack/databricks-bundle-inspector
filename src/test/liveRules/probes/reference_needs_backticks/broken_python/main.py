import sys

if "{{" in sys.argv[1]:
    raise ValueError("PASSED_ON_AS_TEXT " + sys.argv[1])
print(sys.argv[1])
