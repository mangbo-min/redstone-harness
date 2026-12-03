/*
 * Probe any block state of a schematic on the official 1.20.4 server.
 *
 *   PROBES="g8@143,1,8;g9@159,1,8" node vanilla/probe_vanilla.js specs/auto_full_adder.json [--base x,y,z]
 *
 * Reads dust power via `execute if block ... [power=N]`, and boolean props via
 * `execute if block ... [prop=true|false]`, so the client cache cannot lie.
 * Prints one row per input combination.
 */

const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')
const Vec3 = require('vec3')
const { Rcon } = require('./rcon')
const { loadSchematic, isAir, blockName, withProperty } = require('./schem')

const HOST = process.env.VANILLA_HOST || '127.0.0.1'
const PORT = Number(process.env.VANILLA_PORT || 25565)
const RCON_PORT = Number(process.env.VANILLA_RCON_PORT || 25575)
const RCON_PASSWORD = process.env.VANILLA_RCON_PASSWORD || 'redforge'

const SPEC_PATH = process.argv[2]
if (!SPEC_PATH) {
  console.error('usage: PROBES="label@x,y,z;..." node vanilla/probe_vanilla.js <spec.json> [--base x,y,z]')
  process.exit(2)
}

const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'))
const schemPath = path.isAbsolute(spec.schematic)
  ? spec.schematic
  : path.join(__dirname, '..', 'schems', spec.schematic)

let BASE = { x: 1000, y: -60, z: 1000 }
const baseArg = process.argv.indexOf('--base')
if (baseArg > 0) {
  const [x, y, z] = process.argv[baseArg + 1].split(',').map(Number)
  BASE = { x, y, z }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const boolOf = (v) => v === true || v === 'true'
const say = (...a) => console.log(a.join(' '))
let SCHEM = null

const rcon = new Rcon({ host: HOST, port: RCON_PORT, password: RCON_PASSWORD })
const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: `RFP${Date.now().toString(36).slice(-8)}`.slice(0, 16),
  version: '1.20.4',
  auth: 'offline',
})
bot.on('kicked', (r) => say('[kicked]', JSON.stringify(r)))
bot.on('error', (e) => say('[error]', e.message))

async function cmd(command) {
  const reply = await rcon.send(command)
  if (/^(Unknown|Incorrect|That position|Expected|Too many|Could not|Failed)/i.test(reply.trim())) {
    throw new Error(`command failed: ${command} -> ${reply}`)
  }
  return reply
}

async function setBlock(pos, state) {
  const { x, y, z } = typeof pos.x === 'number' ? pos : { x: pos[0], y: pos[1], z: pos[2] }
  const reply = await rcon.send(`setblock ${x} ${y} ${z} ${state} replace`)
  if (/^Could not set the block$/i.test(reply.trim())) {
    const check = await rcon.send(`execute if block ${x} ${y} ${z} ${state}`)
    if (!/^Test passed$/i.test(check.trim())) {
      throw new Error(`setblock ${x} ${y} ${z} ${state} failed -> ${reply} / ${check}`)
    }
  } else if (/^(Unknown|Incorrect|Expected|That position|Too many|Failed)/i.test(reply.trim())) {
    throw new Error(`setblock ${x} ${y} ${z} ${state} failed -> ${reply}`)
  }
}

function world(pos) {
  return { x: BASE.x + pos[0], y: BASE.y + pos[1], z: BASE.z + pos[2] }
}

function stateAt(pos) {
  const { x, y, z } = world(pos)
  return SCHEM.blocks[x - BASE.x + (z - BASE.z) * SCHEM.width + (y - BASE.y) * SCHEM.width * SCHEM.length]?.state ?? null
}

const SOLID_FIRST = new Set([
  'stone', 'redstone_lamp', 'observer', 'piston', 'sticky_piston',
  'redstone_block', 'target', 'iron_block', 'glass', 'smooth_stone', 'quartz_block',
])

function placementOrder() {
  const solid = []
  const rest = []
  for (const b of SCHEM.blocks) {
    if (isAir(b.state)) continue
    const name = blockName(b.state)
    ;(SOLID_FIRST.has(name) ? solid : rest).push(b)
  }
  const byY = (a, b) => a.y - b.y || a.z - b.z || a.x - b.x
  solid.sort(byY)
  rest.sort(byY)
  return solid.concat(rest)
}

async function clearVolume() {
  // Clear a margin so leftover blocks from an earlier/larger board cannot
  // touch this schematic's edge.
  const M = 4
  const x1 = BASE.x - M
  const x2 = BASE.x + SCHEM.width - 1 + M
  const y1 = BASE.y - 1
  const y2 = BASE.y + SCHEM.height - 1 + 2
  const z1 = BASE.z - M
  const z2 = BASE.z + SCHEM.length - 1 + M
  const areaYZ = (y2 - y1 + 1) * (z2 - z1 + 1)
  const step = Math.max(1, Math.min(60, Math.floor(32768 / areaYZ)))
  for (let x = x1; x <= x2; x += step) {
    const xe = Math.min(x + step - 1, x2)
    await cmd(`fill ${x} ${y1} ${z1} ${xe} ${y2} ${z2} minecraft:air replace`)
  }
}

async function placeAll() {
  for (const b of placementOrder()) await setBlock(world([b.x, b.y, b.z]), b.state)
}

async function setLever(pos, desired) {
  const base = stateAt(pos)
  if (!base || blockName(base) !== 'lever') throw new Error(`input at ${pos} is not a lever (got ${base})`)
  await setBlock(world(pos), withProperty(base, 'powered', desired ? 'true' : 'false'))
}

function describes(state) {
  const name = blockName(state)
  if (name === 'redstone_wire') return 'power'
  if (name === 'repeater' || name === 'comparator') return 'powered'
  if (name === 'redstone_torch' || name === 'redstone_wall_torch') return 'lit'
  if (name === 'redstone_lamp') return 'lit'
  if (name === 'lever') return 'powered'
  return null
}

async function readProbe(x, y, z, propOverride) {
  const state = stateAt([x, y, z])
  if (!state) return '?'
  const kind = propOverride || describes(state)
  const name = blockName(state)
  const w = world([x, y, z])
  if (!kind) return name
  if (kind === 'power') {
    // Match on name+power only; dust shape props are irrelevant.
    for (let n = 0; n <= 15; n++) {
      const r = await rcon.send(`execute if block ${w.x} ${w.y} ${w.z} ${name}[power=${n}]`)
      if (/^Test passed$/i.test(r.trim())) return `w${n}`
    }
    return 'w?'
  }
  const t = await rcon.send(`execute if block ${w.x} ${w.y} ${w.z} ${withProperty(state, kind, 'true')}`)
  const f = await rcon.send(`execute if block ${w.x} ${w.y} ${w.z} ${withProperty(state, kind, 'false')}`)
  const isT = /^Test passed$/i.test(t.trim())
  const isF = /^Test passed$/i.test(f.trim())
  if (isT && !isF) return '1'
  if (isF && !isT) return '0'
  return '?'
}

async function step(ticks) {
  await cmd(`tick step ${ticks}`)
  await sleep(ticks * 50 + 500)
}

const probes = (process.env.PROBES || '')
  .split(';')
  .filter(Boolean)
  .map((p) => {
    const [label, spec] = p.includes('@') ? p.split('@') : [p, p]
    const [coords, prop] = spec.split(':')
    const [x, y, z] = coords.split(',').map(Number)
    return { label, x, y, z, prop }
  })

;(async () => {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('login timeout')), 30000)
    bot.once('login', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  await rcon.connect()
  SCHEM = await loadSchematic(schemPath)
  say(`[schem] ${path.basename(schemPath)} ${SCHEM.width}x${SCHEM.height}x${SCHEM.length}`)

  await cmd('gamerule doDaylightCycle false')
  await cmd('gamerule randomTickSpeed 0')
  await cmd('gamerule doMobSpawning false')
  await cmd('gamerule doWeatherCycle false')
  await cmd('time set noon')
  await cmd('weather clear')

  const M = 4
  const x1 = BASE.x - M
  const x2 = BASE.x + SCHEM.width - 1 + M
  const z1 = BASE.z - M
  const z2 = BASE.z + SCHEM.length - 1 + M
  await cmd(`forceload add ${x1} ${z1} ${x2} ${z2}`)
  const mid = world([Math.floor(SCHEM.width / 2), SCHEM.height + 6, Math.floor(SCHEM.length / 2)])
  await cmd(`tp ${bot.username} ${mid.x} ${mid.y} ${mid.z}`)
  await sleep(1500)
  await bot.waitForChunksToLoad()
  await cmd('tick freeze')

  const combos = (process.env.COMBOS || '0,1,2,3,4,5,6,7').split(',').map(Number)
  say('a b c | ' + probes.map((p) => p.label).join(' | '))
  for (const value of combos) {
    const bits = [(value >> 0) & 1, (value >> 1) & 1, (value >> 2) & 1]
    await clearVolume()
    await placeAll()
    await step(spec.settleTicks ?? 20)
    const names = Object.keys(spec.inputs)
    for (const [i, name] of names.entries()) {
      await setLever(spec.inputs[name].pos, bits[i] === 1)
    }
    await step(spec.advanceTicks ?? 600)
    const vals = []
    for (const p of probes) vals.push(await readProbe(p.x, p.y, p.z, p.prop))
    say(`${bits.join(' ')} | ${vals.join(' | ')}`)
  }

  await cmd('tick unfreeze')
  await cmd(`forceload remove ${x1} ${z1} ${x2} ${z2}`)
  rcon.close()
  bot.quit()
  setTimeout(() => process.exit(0), 300)
})().catch(async (e) => {
  say('[fatal]', e.stack || e.message)
  try { await cmd('tick unfreeze') } catch {}
  rcon.close()
  bot.quit()
  setTimeout(() => process.exit(2), 300)
})
