"""A stand-in for a server: takes arguments, imports a module of the project,
writes to both streams, and with `forever` never ends."""
import sys
import time

from shop.pricing import busiest

print("args:", sys.argv[1:])
print("to stderr", file=sys.stderr)
print("busiest:", busiest(30000), "guarded:", hasattr(busiest, "__wrapped__"))
if "forever" in sys.argv:
    print("listening at http://127.0.0.1:8123/")
    while True:
        time.sleep(0.05)
