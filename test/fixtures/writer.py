import os
import random
import requests

name = input("name? ")
with open("out.txt", "w") as f:
    f.write(name)
with open("out.txt") as f:
    print(f.read())
os.remove("out.txt")
print(random.random())
