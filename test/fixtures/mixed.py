import collections
import math
from helpers import label


def fib(n):
    if n < 2:
        return n
    return fib(n - 1) + fib(n - 2)


def count_primes(limit):
    count = 0
    for n in range(2, limit):
        prime = True
        for d in range(2, int(math.sqrt(n)) + 1):
            if n % d == 0:
                prime = False
                break
        if prime:
            count += 1
    return count


def tally(words):
    return collections.Counter(words).most_common(2)


def shout(text):
    return text.upper() + "!"


print(label(fib(27)))
print(count_primes(60000))
print(tally(["a", "b", "a", "c", "a", "b"]))
print(shout("party"))
