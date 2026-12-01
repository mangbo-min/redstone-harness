"""Same-level NOT gate with every block physically supported.

Layout (structure y=0 is a full stone floor):

    x=0      lever (floor-mounted)
    x=1      input dust
    x=2      stone block
    x=3      wall torch attached to the block's east face
    x=4      output dust
    x=5      redstone lamp

Unlike the earlier prototype, the dust and the torch all sit on / attach to
real blocks, so vanilla should keep them after a block update.
"""

import os

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
WIRE = "minecraft:redstone_wire[east=none,north=none,power=0,south=none,west=none]"
LEVER = "minecraft:lever[face=floor,facing=north,powered=false]"
WALL_TORCH = "minecraft:redstone_wall_torch[facing=east,lit=true]"
LAMP = "minecraft:redstone_lamp[lit=false]"

W, H, L = 6, 2, 3
Z = 1

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}
for x in range(W):
    for z in range(L):
        blocks[(x, 0, z)] = STONE

blocks[(0, 1, Z)] = LEVER
blocks[(1, 1, Z)] = WIRE
blocks[(2, 1, Z)] = STONE
blocks[(3, 1, Z)] = WALL_TORCH
blocks[(4, 1, Z)] = WIRE
blocks[(5, 1, Z)] = LAMP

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
        "Name": String("harness_not_wall"),
        "Author": String("RedForge test harness"),
        "Description": String("Same-level wall-torch NOT gate, fully supported"),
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

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", "not_wall.schem")
root.save(out, gzipped=True)
print(out)
print("lever", (0, 1, Z), "torch", (3, 1, Z), "lamp", (5, 1, Z))
