"""Make Node's configure list the ICU sources in a fixed order.

configure.py collects the ICU source files with os.walk and keeps the order the file system returns
them in. That order varies between machines, and the link order of ICU's objects follows it, so two
builds of the same source on different hosts gave different bytes. This sorts the list.

    python3 node-sorted-sources.py configure.py
"""

import sys

OLD = "    for file in files:\n      if file.endswith(('.cpp', '.c', '.h')):"
NEW = "    for file in sorted(files):\n      if file.endswith(('.cpp', '.c', '.h')):"

path = sys.argv[1]
with open(path) as f:
    text = f.read()
if text.count(OLD) != 1:
    sys.exit(f"{path}: glob_to_var has changed; check this script against the new Node")
with open(path, "w") as f:
    f.write(text.replace(OLD, NEW))
print(f"{path}: ICU sources sorted")
