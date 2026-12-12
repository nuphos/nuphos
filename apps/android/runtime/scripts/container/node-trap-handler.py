"""Turn off V8's WebAssembly trap handler for the Android build of Node.js.

Node's android-patches/trap-handler.h.patch does this upstream, but it no longer applies to Node 24
because V8 has added platforms to the #if chain it edits. This makes the same change by replacing the
whole chain with "V8_TRAP_HANDLER_SUPPORTED false", for the target and for the x86_64 host tools
(mksnapshot, which runs the arm64 simulator) alike, as the upstream patch does. Without the trap
handler V8 bounds-checks WebAssembly memory accesses explicitly, which costs some WebAssembly speed
and nothing else.

    python3 node-trap-handler.py deps/v8/src/trap-handler/trap-handler.h
"""

import sys

HEAD = "// X64 on Linux, Windows, MacOS, FreeBSD."
TAIL = "// Everything else is unsupported.\n#else\n#define V8_TRAP_HANDLER_SUPPORTED false\n#endif\n"

path = sys.argv[1]
with open(path) as f:
    text = f.read()
start = text.find(HEAD)
end = text.find(TAIL, start)
if start < 0 or end < 0:
    sys.exit(f"{path}: the trap handler #if chain has changed; check this script against the new V8")
with open(path, "w") as f:
    f.write(text[:start] + "#define V8_TRAP_HANDLER_SUPPORTED false\n" + text[end + len(TAIL):])
print(f"{path}: trap handler disabled")
