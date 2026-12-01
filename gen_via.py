"""Prototype: a supported layer-up via from the cell plane to net layer 1.

Vertical model under test:

    Y=0  stone floor
    Y=1  cell logic plane (dust)
    Y=2  first torch (inverts)
    Y=3  platform / second torch block
    Y=4  net layer 1 (dust on the Y=3 platform)

Two torches in series restore polarity, so the via is non-inverting.
The platform above the cell plane also acts as the ceiling of the cell row.

Also places an isolated dummy dust on the platform: it must stay unpowered
when the via input toggles, proving there is no accidental crosstalk.
"""

import os

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
LEVER = "minecraft:lever[face=floor,facing=north,powered=false]"
TORCH = "minecraft:redstone_torch[lit=true]"
LAMP = "minecraft:redstone_lamp[lit=false]"
WIRE = "minecraft:redstone_wire[east=none,north=none,power=0,south=none,west=none]"

W, H, L = 6, 5, 5
Z = 2

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}

# Stone floor under the cell plane and stone platform at Y=3 for net layer 1.
for x in range(W):
    for z in range(L):
        blocks[(x, 0, z)] = STONE
for x in range(W):
    for z in range(L):
        blocks[(x, 3, z)] = STONE

blocks[(0, 1, Z)] = LEVER
blocks[(1, 1, Z)] = WIRE
blocks[(2, 1, Z)] = STONE      # input block
blocks[(2, 2, Z)] = TORCH      # stage 1 (inverting)
blocks[(2, 3, Z)] = STONE      # tower block, also part of the platform
blocks[(2, 4, Z)] = TORCH      # stage 2 (restores polarity)
blocks[(3, 4, Z)] = WIRE       # net-layer output port
blocks[(4, 4, Z)] = LAMP

blocks[(1, 4, 1)] = WIRE       # isolated dummy: must stay off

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
        "Name": String("harness_via_up"),
        "Author": String("RedForge test harness"),
        "Description": String("Supported non-inverting two-torch layer-up via"),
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

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", "via_up.schem")
root.save(out, gzipped=True)
print(out)
print("lever", (0, 1, Z), "out", (3, 4, Z), "lamp", (4, 4, Z), "dummy", (1, 4, 1))
