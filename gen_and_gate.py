"""Hand-built 2-input AND gate for the MCHPRS harness.

Canonical design: invert A and B with torches, OR the inverted signals on a
wire, then invert again.  Levers are wall-mounted and must face *west* (the
lever sits on the west side of its block).

Origin (0,0,0), circuit starts at (2,0,2):

  lever A (3,0,2) -> block (4,0,2) -> torch (4,1,2)
  lever B (3,0,4) -> block (4,0,4) -> torch (4,1,4)
  torches drive wire (5,1,2)/(5,1,3)/(5,1,4) -> (6,1,3)
  wire (6,1,3) -> block (7,1,3) -> wall torch (8,1,3) -> lamp (9,1,3)

Lamp lit == A AND B.

`--broken` writes a second schematic whose B lever faces east instead of west.
That lever then fails to power its block, so the lamp is always off and the
truth table must fail -- the harness uses it as a negative control.
"""

import os
import sys

from nbtlib import ByteArray, Compound, File, Int, IntArray, List, Long, Short, String

AIR = "minecraft:air"
STONE = "minecraft:stone"
WIRE = "minecraft:redstone_wire[east=none,north=none,power=0,south=none,west=none]"
TORCH = "minecraft:redstone_torch[lit=true]"
WALL_TORCH = "minecraft:redstone_wall_torch[facing=east,lit=true]"
LAMP_OFF = "minecraft:redstone_lamp[lit=false]"

W, H, L = 12, 3, 7
MX, MZ = 2, 2


def lever(facing: str) -> str:
    return f"minecraft:lever[face=wall,facing={facing},powered=false]"


def build(filename: str, broken: bool) -> None:
    blocks = {(x, y, z): AIR for x in range(W) for y in range(H) for z in range(L)}

    for dz, facing in ((0, "west"), (2, "east" if broken else "west")):
        z = MZ + dz
        blocks[(MX + 1, 0, z)] = lever(facing)
        blocks[(MX + 2, 0, z)] = STONE
        blocks[(MX + 2, 1, z)] = TORCH

    for pos in [
        (MX + 3, 1, MZ),
        (MX + 3, 1, MZ + 1),
        (MX + 3, 1, MZ + 2),
        (MX + 4, 1, MZ + 1),
    ]:
        blocks[pos] = WIRE

    blocks[(MX + 5, 1, MZ + 1)] = STONE
    blocks[(MX + 6, 1, MZ + 1)] = WALL_TORCH
    blocks[(MX + 7, 1, MZ + 1)] = LAMP_OFF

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
            "Name": String("harness_and_broken" if broken else "harness_and"),
            "Author": String("RedForge test harness"),
            "Description": String("Broken B lever orientation" if broken else "2-input AND gate"),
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

    root.save(filename, gzipped=True)
    print(filename)


out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schems")
os.makedirs(out_dir, exist_ok=True)
build(os.path.join(out_dir, "and_gate.schem"), broken=False)
if "--broken" in sys.argv:
    build(os.path.join(out_dir, "and_gate_broken.schem"), broken=True)

print("W,H,L =", W, H, L)
print("lever_a", (MX + 1, 0, MZ), "lever_b", (MX + 1, 0, MZ + 2), "lamp", (MX + 7, 1, MZ + 1))
