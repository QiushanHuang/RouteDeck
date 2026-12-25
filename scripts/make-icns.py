"""Pack the Swift-generated PNGs into a macOS icon without a GUI service."""
from pathlib import Path
from struct import pack
import sys

source, output = map(Path, sys.argv[1:])
chunks = []
for size, ordinary, retina in [(16,"icp4","ic11"), (32,"icp5","ic12"),
                              (128,"ic07","ic13"), (256,"ic08","ic14"), (512,"ic09","ic10")]:
    for code, suffix in [(ordinary,""),(retina,"@2x")]:
        png = (source / f"icon_{size}x{size}{suffix}.png").read_bytes()
        assert png.startswith(b"\x89PNG\r\n\x1a\n")
        chunks.append(code.encode("ascii")+pack(">I",len(png)+8)+png)
payload = b"".join(chunks)
output.write_bytes(b"icns"+pack(">I",len(payload)+8)+payload)
