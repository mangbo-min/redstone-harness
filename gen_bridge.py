"""Prototype: two independent nets crossing in the same plane.

This is the primitive a real router needs.  The lower net runs along X at the
logic plane (y=1).  The upper net climbs two steps, crosses above the lower net
at y=3, then descends on the far side.  The staircase is non-inverting and
bidirectional, so the same geometry works for up and down.

Layout (side view, X fixed at 8):

    y=3                dust dust dust dust   <- cross-over run
    y=2            stone dust stone stone
    y=1  lever dust stone dust                          dust lamp
    y=0  ================ stone floor ================

The lower net is dust along z=10, x=2..10, with a lamp at x=11.  The bridge
crosses it at (8, 1..3, 10).  A dummy dust island sits above the lower net at
(5, 3, 10): it must stay unpowered in every case, proving the crossing does not
leak sideways or through the support blocks.
"""

import os

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
LEVER = "minecraft:lever[face=floor,facing=north,powered=false]"
LAMP = "minecraft:redstone_lamp[lit=false]"

W, H, L = 20, 5, 20

blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}
for x in range(W):
    for z in range(L):
        blocks[(x, 0, z)] = STONE

# Lower net L: straight dust along X at the logic plane.
blocks[(1, 1, 10)] = LEVER
for x in range(2, 11):
    blocks[(x, 1, 10)] = "DUST"
blocks[(11, 1, 10)] = LAMP

# Upper net U: staircase up (+z), cross-over run at y=3, staircase down (+z).
blocks[(8, 1, 2)] = LEVER
blocks[(8, 1, 3)] = "DUST"
blocks[(8, 1, 4)] = STONE
blocks[(8, 2, 4)] = "DUST"
blocks[(8, 2, 5)] = STONE
for z in range(5, 15):
    blocks[(8, 3, z)] = "DUST"       # cross-over run
    blocks[(8, 2, z)] = STONE        # its support
blocks[(8, 2, 15)] = "DUST"          # first step down
blocks[(8, 1, 15)] = STONE           # support for the step-down dust
blocks[(8, 1, 16)] = "DUST"          # back on the logic plane
blocks[(8, 1, 17)] = LAMP

# Dummy island above the lower net: must never be powered.
blocks[(5, 2, 10)] = STONE
blocks[(5, 3, 10)] = "DUST"

DIRS = {
    "east": (1, 0),
    "north": (0, -1),
    "south": (0, 1),
    "west": (-1, 0),
}


def is_dust(pos) -> bool:
    return blocks.get(pos) == "DUST"


def is_solid(pos) -> bool:
    state = blocks.get(pos, AIR)
    return state not in (AIR, "DUST")


def connection(x, y, z, dx, dz) -> str:
    """Shape of one horizontal side of a dust cell, including the up step."""
    if is_dust((x + dx, y, z + dz)):
        return "side"
    # Up step: a solid block level with this dust, with dust on top of it.
    if is_solid((x + dx, y, z + dz)) and is_dust((x + dx, y + 1, z + dz)):
        return "up"
    return "none"


for (x, y, z), state in list(blocks.items()):
    if state != "DUST":
        continue
    sides = {
        name: connection(x, y, z, dx, dz) for name, (dx, dz) in DIRS.items()
    }
    blocks[(x, y, z)] = (
        "minecraft:redstone_wire[east={},north={},power=0,south={},west={}]".format(
            sides["east"], sides["north"], sides["south"], sides["west"]
        )
    )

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
        "Name": String("harness_bridge"),
        "Author": String("RedForge test harness"),
        "Description": String("Two nets crossing on a supported two-step bridge"),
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

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems", "bridge.schem")
root.save(out, gzipped=True)
print(out)
print("L lever", (1, 1, 10), "L lamp", (11, 1, 10))
print("U lever", (8, 1, 2), "U lamp", (8, 1, 17), "island", (5, 3, 10))
