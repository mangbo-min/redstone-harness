"""Supported, same-level 2-input AND cell.

Logic: Y = A AND B = NOT(NOT A OR NOT B).

Every signal stays on structure y=1 (the "logic plane") and every dust block
sits on the stone floor at y=0, so vanilla block updates cannot drop it.
Wall torches hang on the east face of their input blocks.

    z=2:  lever(0) A dust(1) block(2) torch(3) A' dust(4)
    z=3:                                            dust(4) repeater(5) block(6) torch(7) Y dust(8) lamp(9)
    z=4:  lever(0) B dust(1) block(2) torch(3) B' dust(4)

The repeater is required because a T-shaped dust line does not power the
block to its east; a repeater pointing into the block does.

The levers are test fixtures. The cell ports are A=(1,1,2), B=(1,1,4),
Y=(8,1,3); a cell library would strip x=0 and the lamp.
"""

import os
import sys

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

# Negative control: a repeater with the wrong facing is a diode pointing the
# wrong way, so the final inverter never sees the merged signal.
BROKEN = "--broken" in sys.argv

AIR = "minecraft:air"
STONE = "minecraft:stone"
WIRE = "minecraft:redstone_wire[east=none,north=none,power=0,south=none,west=none]"
LEVER = "minecraft:lever[face=floor,facing=north,powered=false]"
WALL_TORCH = "minecraft:redstone_wall_torch[facing=east,lit=true]"
REPEATER = (
    "minecraft:repeater[delay=1,facing={},locked=false,powered=false]"
).format("east" if BROKEN else "west")
LAMP = "minecraft:redstone_lamp[lit=false]"

W, H, L = 10, 2, 6
ZA, ZB, ZC = 2, 4, 3
XLEVER = 0
XIN = 1
XBLOCK = 2
XTORCH = 3
XDUST = 4
XREP = 5
XBLOCK2 = 6
XTORCH2 = 7
XY = 8
XLAMP = 9

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}
for x in range(W):
    for z in range(L):
        blocks[(x, 0, z)] = STONE

for z in (ZA, ZB):
    blocks[(XLEVER, 1, z)] = LEVER
    blocks[(XIN, 1, z)] = WIRE
    blocks[(XBLOCK, 1, z)] = STONE
    blocks[(XTORCH, 1, z)] = WALL_TORCH
    blocks[(XDUST, 1, z)] = WIRE

blocks[(XDUST, 1, ZC)] = WIRE
blocks[(XREP, 1, ZC)] = REPEATER
blocks[(XBLOCK2, 1, ZC)] = STONE
blocks[(XTORCH2, 1, ZC)] = WALL_TORCH
blocks[(XY, 1, ZC)] = WIRE
blocks[(XLAMP, 1, ZC)] = LAMP


def connects(state: str) -> bool:
    return state.startswith(("minecraft:redstone_wire", "minecraft:repeater"))


def wire(dirs: dict) -> str:
    return (
        "minecraft:redstone_wire[east={east},north={north},power=0,"
        "south={south},west={west}]"
    ).format(
        east="side" if dirs["east"] else "none",
        north="side" if dirs["north"] else "none",
        south="side" if dirs["south"] else "none",
        west="side" if dirs["west"] else "none",
    )


# MCHPRS (and vanilla) keep the pasted connection shape until a neighbour
# update, so write the real shape instead of a bare dot.  A wrong shape makes
# a T-junction refuse to power the block / repeater it faces.
for (x, y, z), state in list(blocks.items()):
    if not state.startswith("minecraft:redstone_wire"):
        continue
    blocks[(x, y, z)] = wire({
        "north": connects(blocks.get((x, y, z - 1), "")),
        "south": connects(blocks.get((x, y, z + 1), "")),
        "east": connects(blocks.get((x + 1, y, z), "")),
        "west": connects(blocks.get((x - 1, y, z), "")),
    })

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
        "Name": String("harness_and_cell_broken" if BROKEN else "harness_and_cell"),
        "Author": String("RedForge test harness"),
        "Description": String(
            "Broken: repeater facing east (input on the wrong side)"
            if BROKEN
            else "Supported same-level 2-input AND cell"
        ),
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

name = "and_cell_broken.schem" if BROKEN else "and_cell.schem"
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", name)
root.save(out, gzipped=True)
print(out)
print("A", (XIN, 1, ZA), "B", (XIN, 1, ZB), "Y", (XY, 1, ZC), "lamp", (XLAMP, 1, ZC))

