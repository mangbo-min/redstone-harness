/*
 * Vanilla-only redstone semantics acceptance tests (1.20.4 server, RCON).
 *
 * These cover the five behaviours that a naive simulator tends to get wrong:
 *   1. quasi-connectivity (QC)
 *   2. update order / simultaneous multi-input changes
 *   3. 0-tick (same-tick) pulses
 *   4. redstone torch burnout
 *   5. repeater locking
 *
 * They are deliberately separate from the MCHPRS truth-table specs: MCHPRS is
 * only a fast oracle and does not model every vanilla quirk. The checks below
 * run against the official server and answer with `execute if block`.
 *
 *   node vanilla/features.js
 */

const { Rcon } = require('./rcon')

const HOST = process.env.VANILLA_HOST || '127.0.0.1'
const PORT = Number(process.env.VANILLA_RCON_PORT || 25575)
const PASSWORD = process.env.VANILLA_RCON_PASSWORD || 'redforge'
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[fatal] invalid VANILLA_RCON_PORT: ${process.env.VANILLA_RCON_PORT}`)
  process.exit(2)
}

// Far away from the full-adder acceptance area (1000, 1000).
const BASE = { x: 2000, y: -60, z: 2000 }
const FORCELOAD = [BASE.x - 8, BASE.z - 10, BASE.x + 56, BASE.z + 12]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let rcon = null
let rconReady = false
let cleaned = false
let passed = 0
let failed = 0

async function cleanup() {
  if (cleaned) return
  cleaned = true
  if (rconReady) {
    try {
      await cmd('tick unfreeze')
    } catch {}
    try {
      await cmd(`forceload remove ${FORCELOAD.join(' ')}`)
    } catch {}
  }
  try {
    if (rcon) rcon.close()
  } catch {}
}

const pos = (dx, dy, dz) => `${BASE.x + dx} ${BASE.y + dy} ${BASE.z + dz}`

async function cmd(command) {
  return rcon.send(command)
}

async function set(dx, dy, dz, state) {
  await cmd(`setblock ${pos(dx, dy, dz)} ${state} replace`)
}

async function fillAir(dx0, dy0, dz0, dx1, dy1, dz1) {
  await cmd(`fill ${pos(dx0, dy0, dz0)} ${pos(dx1, dy1, dz1)} minecraft:air replace`)
}

async function isBlock(dx, dy, dz, state) {
  const reply = await cmd(`execute if block ${pos(dx, dy, dz)} ${state}`)
  return /^Test passed$/i.test(reply.trim())
}

// `/tick step` schedules the ticks and returns immediately; wait for them.
async function step(ticks) {
  await cmd(`tick step ${ticks}`)
  await sleep(ticks * 50 + 400)
}

async function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`[ok]   ${name}`)
  } else {
    failed++
    console.log(`[FAIL] ${name}${detail ? ` -- ${detail}` : ''}`)
  }
}

async function resetBoard() {
  const x0 = -4
  const z0 = -6
  const x1 = 50
  const z1 = 8
  await fillAir(x0, 1, z0, x1, 6, z1)
  // Floor (also supplies support for levers/repeaters/pistons).
  await cmd(`fill ${pos(x0, 0, z0)} ${pos(x1, 0, z1)} minecraft:stone replace`)
}

// 1. Quasi-connectivity: the piston has no direct power; the block above it is
//    strongly powered by a repeater, which is enough for the piston to extend.
async function testQuasiConnectivity() {
  const piston = 'minecraft:piston[facing=east,extended=false]'
  const pistonOut = 'minecraft:piston[facing=east,extended=true]'
  await set(0, 1, 0, piston)
  await set(0, 2, 0, 'minecraft:stone') // block directly above the piston
  await set(0, 1, -1, 'minecraft:stone') // support for the repeater
  await set(0, 2, -1, 'minecraft:repeater[delay=1,facing=north,locked=false,powered=false]')
  await set(0, 2, -2, 'minecraft:air') // input cell
  await step(10)
  await check('quasi-connectivity: unpowered piston is retracted', await isBlock(0, 1, 0, piston))

  await set(0, 2, -2, 'minecraft:redstone_block')
  await step(10)
  await check('quasi-connectivity: powered block above extends the piston', await isBlock(0, 1, 0, pistonOut))

  await set(0, 2, -2, 'minecraft:air')
  await step(10)
  await check('quasi-connectivity: removing the power retracts the piston', await isBlock(0, 1, 0, piston))
}

// 2. Update order: all inputs are changed while the game is frozen, so they are
//    delivered in the same tick. The fan-in must settle to the right value in
//    both directions instead of latching a transient.
async function testSimultaneousUpdate() {
  await set(10, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await set(10, 1, 2, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await set(11, 1, 0, 'minecraft:redstone_wire[power=0]')
  await set(11, 1, 2, 'minecraft:redstone_wire[power=0]')
  for (const z of [0, 1, 2]) await set(12, 1, z, 'minecraft:redstone_wire[power=0]')
  await set(13, 1, 1, 'minecraft:redstone_wire[power=0]')
  await set(14, 1, 1, 'minecraft:redstone_lamp[lit=false]')
  await step(10)
  await check('update order: initial lamp is off', await isBlock(14, 1, 1, 'minecraft:redstone_lamp[lit=false]'))

  await set(10, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=true]')
  await set(10, 1, 2, 'minecraft:lever[face=floor,facing=north,powered=true]')
  await step(10)
  await check('update order: both inputs on in one tick -> lamp on', await isBlock(14, 1, 1, 'minecraft:redstone_lamp[lit=true]'))

  await set(10, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await set(10, 1, 2, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await step(10)
  await check('update order: both inputs off in one tick -> lamp off', await isBlock(14, 1, 1, 'minecraft:redstone_lamp[lit=false]'))
}

// 3. 0-tick / same-tick pulse: turning a lever on and off again before a game
//    tick runs must not produce a repeater pulse.
async function testZeroTickPulse() {
  await set(20, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await set(21, 1, 0, 'minecraft:redstone_wire[power=0]')
  await set(22, 1, 0, 'minecraft:repeater[delay=1,facing=west,locked=false,powered=false]')
  await set(23, 1, 0, 'minecraft:redstone_wire[power=0]')
  await set(24, 1, 0, 'minecraft:redstone_lamp[lit=false]')
  await step(10)

  await set(20, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=true]')
  await step(4)
  await check('0-tick: a normal pulse reaches the lamp', await isBlock(24, 1, 0, 'minecraft:redstone_lamp[lit=true]'))

  await set(20, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await step(10)
  await check('0-tick: lamp resets after the normal pulse', await isBlock(24, 1, 0, 'minecraft:redstone_lamp[lit=false]'))

  // Same frozen tick: no `/tick step` between the two writes.
  await set(20, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=true]')
  await set(20, 1, 0, 'minecraft:lever[face=floor,facing=north,powered=false]')
  await step(10)
  await check('0-tick: same-tick on/off is not captured', await isBlock(24, 1, 0, 'minecraft:redstone_lamp[lit=false]'))
}

// 4. Torch burnout: toggling a torch's support block 10 times inside 60 ticks
//    burns it out; it stays dark and recovers after the burnout timer.
async function testTorchBurnout() {
  await set(29, 1, 0, 'minecraft:air')
  await set(30, 1, 0, 'minecraft:repeater[delay=1,facing=west,locked=false,powered=false]')
  await set(31, 1, 0, 'minecraft:stone')
  await set(32, 1, 0, 'minecraft:redstone_wall_torch[facing=east,lit=true]')
  await step(10)
  await check('torch burnout: torch starts lit', await isBlock(32, 1, 0, 'minecraft:redstone_wall_torch[facing=east,lit=true]'))

  // 10 short pulses, 6 ticks each -> 54 ticks between the first and last.
  for (let i = 0; i < 10; i++) {
    await set(29, 1, 0, 'minecraft:redstone_block')
    await step(3)
    await set(29, 1, 0, 'minecraft:air')
    await step(3)
  }
  await step(5)
  await check('torch burnout: torch is burnt out (dark)', await isBlock(32, 1, 0, 'minecraft:redstone_wall_torch[facing=east,lit=false]'))

  await step(300)
  await check('torch burnout: torch recovers afterwards', await isBlock(32, 1, 0, 'minecraft:redstone_wall_torch[facing=east,lit=true]'))
}

// 5. Repeater locking: a powered repeater pointing into another one's side
//    freezes its output until the lock is released.
async function testRepeaterLock() {
  await set(39, 1, 0, 'minecraft:redstone_block')
  await set(40, 1, 0, 'minecraft:repeater[delay=1,facing=west,locked=false,powered=false]')
  await set(41, 1, 0, 'minecraft:redstone_wire[power=0]')
  await set(42, 1, 0, 'minecraft:redstone_lamp[lit=false]')
  await set(40, 1, -1, 'minecraft:repeater[delay=1,facing=north,locked=false,powered=false]')
  await set(40, 1, -2, 'minecraft:air')
  await step(10)
  await check('repeater lock: main repeater output is on', await isBlock(42, 1, 0, 'minecraft:redstone_lamp[lit=true]'))

  await set(40, 1, -2, 'minecraft:redstone_block')
  await step(10)
  await check('repeater lock: side repeater reports locked', await isBlock(40, 1, 0, 'minecraft:repeater[delay=1,facing=west,locked=true,powered=true]'))

  await set(39, 1, 0, 'minecraft:air')
  await step(10)
  await check('repeater lock: output stays on while locked', await isBlock(42, 1, 0, 'minecraft:redstone_lamp[lit=true]'))

  await set(40, 1, -2, 'minecraft:air')
  await step(10)
  await check('repeater lock: output falls after unlock', await isBlock(42, 1, 0, 'minecraft:redstone_lamp[lit=false]'))
}

async function main() {
  rcon = new Rcon({ host: HOST, port: PORT, password: PASSWORD })
  await rcon.connect()
  rconReady = true
  await cmd('gamerule doDaylightCycle false')
  await cmd('gamerule randomTickSpeed 0')
  await cmd('gamerule doMobSpawning false')
  await cmd(`forceload add ${FORCELOAD.join(' ')}`)
  await cmd('tick freeze')
  await resetBoard()

  await testQuasiConnectivity()
  await testSimultaneousUpdate()
  await testZeroTickPulse()
  await testTorchBurnout()
  await testRepeaterLock()

  console.log(`\n[features] ${passed}/${passed + failed} checks passed`)
  return failed === 0 ? 0 : 1
}

;(async () => {
  let exitCode = 2
  try {
    exitCode = await main()
  } catch (e) {
    console.error('[fatal]', e.stack || e.message)
    exitCode = 2
  } finally {
    await cleanup()
  }
  await sleep(300)
  process.exit(exitCode)
})()
