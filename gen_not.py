"""Minimal NOT gate: wall lever -> block -> standing torch -> lamp."""

import os

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
LEVER_OFF = "minecraft:lever[face=wall,facing=west,powered=false]"
TORCH = "minecraft:redstone_torch[lit=true]"
LAMP_OFF = "minecraft:redstone_lamp[lit=false]"

W, H, L = 9, 2, 5
MX, MZ = 2, 2

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}
blocks[(MX, 0, MZ)] = STONE
blocks[(MX - 1, 0, MZ)] = LEVER_OFF
blocks[(MX, 1, MZ)] = TORCH
blocks[(MX + 1, 1, MZ)] = LAMP_OFF

palette = [AIR]
ids = {AIR: 0}
data = []
for y in range(H):
    for z in range(L):
        for x in range(W):
            state = blocks[(x, y, z)]
            if state not in ids:
                ids[state] = len(palette)
                palette.append(state)
            data.append(ids[state])

root = File({"Schematic": Compound({
    "Version": Int(3),
    "DataVersion": Int(3465),
    "Metadata": Compound({
        "Name": String("harness_not"),
        "Author": String("RedForge test harness"),
        "Description": String("Minimal NOT gate"),
        "Date": Long(0),
        "Software": String("redforge-harness"),
    }),
    "Width": Short(W),
    "Height": Short(H),
    "Length": Short(L),
    "Offset": IntArray([0, 0, 0]),
    "Blocks": Compound({
        "Palette": Compound({String(k): Int(v) for k, v in ids.items()}),
        "Data": ByteArray([b if b < 128 else b - 256 for b in data]),
        "BlockEntities": List[Compound]([]),
    }),
    "Entities": List[Compound]([]),
})})

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", "not_gate.schem")
root.save(out, gzipped=True)
print(out)
print("lever", (MX - 1, 0, MZ), "block", (MX, 0, MZ), "torch", (MX, 1, MZ), "lamp", (MX + 1, 1, MZ))
