// Sponge v3 (.schem, Palette/Data/BlockEntities) reader for the vanilla runner.
//
// The schematic uses the Sponge "v2 block encoding" that RedForge emits:
//   Blocks.Palette : { "<block state string>": <varint index>, ... }
//   Blocks.Data    : varint-encoded palette indices, x + z*Width + y*Width*Length
// We only need name + state string + position, so we keep it dependency-light
// (prismarine-nbt is already a transitive dependency of mineflayer).

const fs = require('fs')
const nbt = require('prismarine-nbt')

function decodeVarints(buf) {
  const out = []
  let value = 0
  let shift = 0
  for (const byte of buf) {
    value |= (byte & 0x7f) << shift
    if (byte & 0x80) {
      shift += 7
    } else {
      out.push(value >>> 0)
      value = 0
      shift = 0
    }
  }
  return out
}

async function loadSchematic(path) {
  const parsed = await nbt.parse(fs.readFileSync(path))
  const s = nbt.simplify(parsed.parsed).Schematic
  const { Width: width, Height: height, Length: length } = s
  const blocks = s.Blocks

  // Palette may be an array (v3) or an object (v2).
  const byIndex = []
  if (Array.isArray(blocks.Palette)) {
    for (const entry of blocks.Palette) byIndex.push(entry)
  } else {
    for (const [state, index] of Object.entries(blocks.Palette)) byIndex[index] = state
  }

  const indices = decodeVarints(blocks.Data)
  const expected = width * height * length
  if (indices.length !== expected) {
    throw new Error(`schematic Data length ${indices.length} != ${expected}`)
  }

  const list = []
  for (let y = 0; y < height; y++) {
    for (let z = 0; z < length; z++) {
      for (let x = 0; x < width; x++) {
        const state = byIndex[indices[x + z * width + y * width * length]]
        list.push({ x, y, z, state })
      }
    }
  }

  return {
    name: s.Metadata && s.Metadata.Name,
    dataVersion: s.DataVersion,
    width,
    height,
    length,
    blocks: list,
  }
}

function isAir(state) {
  return state === 'minecraft:air' || state === 'minecraft:cave_air'
}

function blockName(state) {
  return state.replace(/^minecraft:/, '').replace(/\[.*$/, '')
}

// Replace one property inside a block state string, keeping the rest intact.
function withProperty(state, key, value) {
  const match = state.match(/^([^[]+)(?:\[(.*)\])?$/)
  if (!match) throw new Error(`bad block state: ${state}`)
  const [, base, props] = match
  const parts = props ? props.split(',').filter(Boolean) : []
  let replaced = false
  const next = parts.map((part) => {
    const [k, v] = part.split('=')
    if (k === key) {
      replaced = true
      return `${k}=${value}`
    }
    return part
  })
  if (!replaced) next.push(`${key}=${value}`)
  return `${base}[${next.join(',')}]`
}

function getProperty(state, key) {
  const m = state.match(/\[(.*)\]/)
  if (!m) return undefined
  for (const part of m[1].split(',')) {
    const [k, v] = part.split('=')
    if (k === key) return v
  }
  return undefined
}

module.exports = { loadSchematic, isAir, blockName, withProperty, getProperty }
