"""Prototype: a non-inverting dust staircase climbing two blocks.

    Y=1  dust on the floor
    Y=2  dust on top of the Y=1 block (one step up)
    Y=3  dust on top of the Y=2 block (second step up)

Signal climbs one block per horizontal cell via the dust `up` connection.
No inversion and no repeater delay, but it costs horizontal area.
"""

import os

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
LEVER = "minecraft:lever[face=floor,facing=north,powered=false]"
LAMP = "minecraft:redstone_lamp[lit=false]"

W, H, L = 6, 4, 3
Z = 1

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}
for x in range(W):
    for z in range(L):
        blocks[(x, 0, z)] = STONE

blocks[(0, 1, Z)] = LEVER
blocks[(1, 1, Z)] = "minecraft:redstone_wire[east=up,north=none,power=0,south=none,west=none]"
blocks[(2, 1, Z)] = STONE
blocks[(2, 2, Z)] = "minecraft:redstone_wire[east=up,north=none,power=0,south=none,west=none]"
blocks[(3, 2, Z)] = STONE
blocks[(3, 3, Z)] = "minecraft:redstone_wire[east=none,north=none,power=0,south=none,west=none]"
blocks[(4, 3, Z)] = LAMP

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
        "Name": String("harness_stair_up"),
        "Author": String("RedForge test harness"),
        "Description": String("Non-inverting two-step dust staircase"),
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

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", "stair_up.schem")
root.save(out, gzipped=True)
print(out)
print("lever", (0, 1, Z), "mid", (2, 2, Z), "top", (3, 3, Z), "lamp", (4, 3, Z))
