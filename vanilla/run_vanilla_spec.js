/*
 * Vanilla 1.20.4 acceptance runner (no plugins, no mods).
 *
 *   node vanilla/run_vanilla_spec.js specs/full_adder.json
 *
 * Same spec format as run_spec.js, but:
 *   - blocks are placed with RCON /setblock instead of WorldEdit //paste
 *   - time is controlled with /tick freeze + /tick step instead of /radvance
 *   - outputs are read through mineflayer block state properties
 *
 * Exit codes: 0 = truth table matched, 1 = mismatch, 2 = harness error.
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
for (const [label, value, raw] of [
  ['VANILLA_PORT', PORT, process.env.VANILLA_PORT],
  ['VANILLA_RCON_PORT', RCON_PORT, process.env.VANILLA_RCON_PORT],
]) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    console.error(`[fatal] invalid ${label}: ${raw}`)
    process.exit(2)
  }
}

const SPEC_PATH = process.argv[2]
if (!SPEC_PATH) {
  console.error('usage: node vanilla/run_vanilla_spec.js <spec.json> [--base x,y,z]')
  process.exit(2)
}

// 可选：临时提高 `/tick rate`（单位 TPS），并用 `/time query gametime` 精确
// 等待 `/tick step` 推进完指定数量的游戏 tick。逻辑与 20 TPS 完全相同，只是
// 缩短墙钟时间；不设置该环境变量时保持原来的 20 TPS + 固定 sleep 行为。
// Optional: raise `/tick rate` (TPS) during the run and wait precisely for the
// requested number of game ticks via `/time query gametime`. The tick sequence
// is identical to 20 TPS, only wall time shrinks; leaving the env var unset
// keeps the original 20 TPS + fixed-sleep behavior.
const TICK_RATE = Number(process.env.RF_TICK_RATE || 0)
if (!Number.isFinite(TICK_RATE) || TICK_RATE < 0) {
  console.error(`[fatal] invalid RF_TICK_RATE: ${process.env.RF_TICK_RATE}`)
  process.exit(2)
}

let spec
try {
  spec = JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8'))
} catch (err) {
  console.error(`[fatal] cannot read spec ${SPEC_PATH}: ${err.message}`)
  process.exit(2)
}
if (!spec || typeof spec.schematic !== 'string' || !Array.isArray(spec.cases) || spec.cases.length === 0) {
  console.error('[fatal] spec must contain a schematic path and at least one case')
  process.exit(2)
}
const schemPath = path.isAbsolute(spec.schematic)
  ? spec.schematic
  : path.join(__dirname, '..', 'schems', spec.schematic)
if (!fs.existsSync(schemPath)) {
  console.error(`[fatal] schematic not found: ${schemPath}`)
  process.exit(2)
}

// Base is the schematic origin. Put it far from spawn so nothing interferes.
let BASE = { x: 1000, y: -60, z: 1000 }
const baseArg = process.argv.indexOf('--base')
if (baseArg > 0) {
  const raw = process.argv[baseArg + 1]
  const parts = raw ? raw.split(',').map(Number) : []
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    console.error(`[fatal] invalid --base (expected x,y,z): ${raw}`)
    process.exit(2)
  }
  BASE = { x: parts[0], y: parts[1], z: parts[2] }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const boolOf = (v) => v === true || v === 'true'
const say = (...a) => console.log(a.join(' '))
const withTimeout = (promise, ms, label) => {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Placeholder that is replaced once we know the schematic size.
let SCHEM = null

const rcon = new Rcon({ host: HOST, port: RCON_PORT, password: RCON_PASSWORD })
const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: `RFV${Date.now().toString(36).slice(-8)}`.slice(0, 16),
  version: '1.20.4',
  auth: 'offline',
})

let shuttingDown = false
let botFatal = null
bot.on('kicked', (r) => {
  say('[kicked]', JSON.stringify(r))
  if (!shuttingDown) botFatal = new Error(`bot kicked: ${JSON.stringify(r)}`)
})
bot.on('error', (e) => {
  say('[error]', e.message)
  if (!shuttingDown && !botFatal) botFatal = e
})
bot.on('end', () => {
  if (!shuttingDown && !botFatal) botFatal = new Error('bot disconnected')
})

function checkBot() {
  if (botFatal) throw botFatal
}

async function cmd(command) {
  const reply = await rcon.send(command)
  if (/^(Unknown|Incorrect|That position|Expected|Too many|Could not|Failed)/i.test(reply.trim())) {
    throw new Error(`command failed: ${command} -> ${reply}`)
  }
  return reply
}

// Vanilla's /setblock reports "Could not set the block" when the target is
// already in exactly that state (Level.setBlock returns false for no-ops), so
// verify the state instead of trusting the reply.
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
  return reply
}

function world(pos) {
  return { x: BASE.x + pos[0], y: BASE.y + pos[1], z: BASE.z + pos[2] }
}

function stateAt(pos) {
  const { x, y, z } = world(pos)
  const s = SCHEM.blocks[x - BASE.x + (z - BASE.z) * SCHEM.width + (y - BASE.y) * SCHEM.width * SCHEM.length]
  return s ? s.state : null
}

const SOLID_FIRST = new Set([
  'stone',
  'redstone_lamp',
  'observer',
  'piston',
  'sticky_piston',
  'redstone_block',
  'target',
  'iron_block',
  'glass',
  'smooth_stone',
  'quartz_block',
])

function placementOrder() {
  const solid = []
  const rest = []
  for (const b of SCHEM.blocks) {
    if (isAir(b.state)) continue
    const name = blockName(b.state)
    if (SOLID_FIRST.has(name)) solid.push(b)
    else rest.push(b)
  }
  const byY = (a, b) => a.y - b.y || a.z - b.z || a.x - b.x
  solid.sort(byY)
  rest.sort(byY)
  return solid.concat(rest)
}

async function clearVolume() {
  // Clear a margin around the schematic too. A previous, larger board at the
  // same base can leave blocks just outside this schematic's box; those can
  // touch its edge and silently change behaviour.
  const M = 4
  const x1 = BASE.x - M
  const x2 = BASE.x + SCHEM.width - 1 + M
  const y1 = BASE.y - 1
  const y2 = BASE.y + SCHEM.height - 1 + 2
  const z1 = BASE.z - M
  const z2 = BASE.z + SCHEM.length - 1 + M
  // /fill caps at 32768 blocks; slice along x so each slice stays under it.
  const areaYZ = (y2 - y1 + 1) * (z2 - z1 + 1)
  const step = Math.max(1, Math.min(60, Math.floor(32768 / areaYZ)))
  for (let x = x1; x <= x2; x += step) {
    const xe = Math.min(x + step - 1, x2)
    await cmd(`fill ${x} ${y1} ${z1} ${xe} ${y2} ${z2} minecraft:air replace`)
  }
  // 大板清空时红石元件会掉落成物品实体；每例都 `//paste`/重放，这些掉落物
  // 只会堆积并拖慢/卡死服务器（36k 实体曾触发 watchdog）。清完立即移除。
  // Clearing a large board drops redstone components as item entities; every
  // case re-places the schematic, so stale drops only pile up and can stall
  // the server (36k items once tripped the watchdog). Remove them right away.
  await cmd('kill @e[type=item]')
}

async function placeAll() {
  const order = placementOrder()
  let n = 0
  for (const b of order) {
    await setBlock(world([b.x, b.y, b.z]), b.state)
    n++
  }
  return n
}

async function setLever(pos, desired) {
  const base = stateAt(pos)
  if (!base || blockName(base) !== 'lever') {
    throw new Error(`input at ${pos} is not a lever (got ${base})`)
  }
  const want = withProperty(base, 'powered', desired ? 'true' : 'false')
  await setBlock(world(pos), want)
}

function readValue(block, type) {
  if (!block) return null
  const p = block.getProperties ? block.getProperties() : {}
  switch (type) {
    case 'lit':
      return boolOf(p.lit)
    case 'powered':
      return boolOf(p.powered)
    case 'power':
      return Number(p.power)
    case 'block':
      return block.name.replace(/^minecraft:/, '')
    default:
      throw new Error(`unknown output type: ${type}`)
  }
}

async function readOutput(def) {
  const w = world(def.pos)
  // Boolean states are checked server-side: the client block cache can lag
  // behind fast /tick step bursts, and the server answer is authoritative.
  if (def.type === 'lit' || def.type === 'powered') {
    const base = stateAt(def.pos)
    if (!base) throw new Error(`no schematic block at output ${def.pos}`)
    const isTrue = await rcon.send(
      `execute if block ${w.x} ${w.y} ${w.z} ${withProperty(base, def.type, 'true')}`
    )
    const isFalse = await rcon.send(
      `execute if block ${w.x} ${w.y} ${w.z} ${withProperty(base, def.type, 'false')}`
    )
    const t = /^Test passed$/i.test(isTrue.trim())
    const f = /^Test passed$/i.test(isFalse.trim())
    if (t && !f) return true
    if (f && !t) return false
    throw new Error(
      `ambiguous state at ${JSON.stringify(w)} for ${def.type} (${base}) -> ${JSON.stringify({ isTrue, isFalse })}`
    )
  }

  let last = '[missing]'
  for (let i = 0; i < 10; i++) {
    const block = bot.blockAt(new Vec3(w.x, w.y, w.z))
    if (block) {
      const v = readValue(block, def.type)
      if (v !== null && String(v) !== 'NaN') return v
      last = JSON.stringify({ name: block.name, props: block.getProperties() })
    }
    await sleep(100)
  }
  throw new Error(`could not read output at ${JSON.stringify(w)} (${last})`)
}

async function gameTime() {
  const reply = await cmd('time query gametime')
  const m = reply.match(/(-?\d+)/)
  if (!m) throw new Error(`could not parse gametime: ${reply}`)
  return Number(m[1])
}

async function step(ticks) {
  if (TICK_RATE > 0) {
    // 等待游戏时间真正前进 ticks 再继续，避免高 tick rate 下固定 sleep 不足。
    // Wait until gametime really advanced by `ticks`; fixed sleeps are not
    // reliable when the tick rate is raised.
    const start = await gameTime()
    await cmd(`tick step ${ticks}`)
    const deadline = Date.now() + (ticks / TICK_RATE) * 1000 + 60000
    while ((await gameTime()) < start + ticks) {
      if (Date.now() > deadline) {
        throw new Error(`tick step ${ticks} timed out at rate ${TICK_RATE}`)
      }
      await sleep(20)
    }
    await sleep(20)
    return
  }
  await cmd(`tick step ${ticks}`)
  // `/tick step` only schedules the ticks; vanilla runs them at 20 TPS and the
  // command returns immediately. Wait long enough for all of them to execute.
  await sleep(ticks * 50 + 500)
}

let rconReady = false
let forcedChunks = []
let cleaned = false

async function cleanup() {
  if (cleaned) return
  cleaned = true
  shuttingDown = true
  if (rconReady) {
    try {
      if (TICK_RATE > 0) await cmd('tick rate 20')
    } catch {}
    try {
      await cmd('tick unfreeze')
    } catch {}
    for (const [fx1, fz1, fx2, fz2] of forcedChunks) {
      try {
        await cmd(`forceload remove ${fx1} ${fz1} ${fx2} ${fz2}`)
      } catch {}
    }
  }
  try {
    rcon.close()
  } catch {}
  try {
    bot.quit()
  } catch {}
}

function loginBot() {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      bot.removeListener('login', onLogin)
      bot.removeListener('kicked', onKicked)
      bot.removeListener('error', onError)
      bot.removeListener('end', onEnd)
      if (err) reject(err)
      else resolve()
    }
    const onLogin = () => finish()
    const onKicked = (reason) =>
      finish(new Error(`bot kicked during login: ${JSON.stringify(reason)}`))
    const onError = (err) => finish(err)
    const onEnd = () => finish(new Error('bot connection closed during login'))
    const timer = setTimeout(() => finish(new Error('login timeout')), 30000)
    bot.once('login', onLogin)
    bot.once('kicked', onKicked)
    bot.once('error', onError)
    bot.once('end', onEnd)
  })
}

async function main() {
  await loginBot()
  checkBot()
  await rcon.connect()
  rconReady = true
  SCHEM = await loadSchematic(schemPath)
  say(`[schem] ${path.basename(schemPath)} ${SCHEM.width}x${SCHEM.height}x${SCHEM.length} dataVersion=${SCHEM.dataVersion}`)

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
  // `/forceload` 一条命令最多 256 个区块；大板（七段译码器 687 宽）要拆成几块。
  const chunkX = (x) => Math.floor(x / 16)
  const chunkZ = (z) => Math.floor(z / 16)
  const cx1 = chunkX(x1)
  const cx2 = chunkX(x2)
  const cz1 = chunkZ(z1)
  const cz2 = chunkZ(z2)
  const stripChunks = Math.max(1, Math.floor(256 / (cz2 - cz1 + 1)))
  const forced = []
  for (let cx = cx1; cx <= cx2; cx += stripChunks) {
    const ce = Math.min(cx + stripChunks - 1, cx2)
    forced.push([cx * 16, cz1 * 16, (ce + 1) * 16 - 1, (cz2 + 1) * 16 - 1])
  }
  for (const [fx1, fz1, fx2, fz2] of forced) {
    await cmd(`forceload add ${fx1} ${fz1} ${fx2} ${fz2}`)
    forcedChunks.push([fx1, fz1, fx2, fz2])
  }

  const mid = world([Math.floor(SCHEM.width / 2), SCHEM.height + 6, Math.floor(SCHEM.length / 2)])
  await cmd(`tp ${bot.username} ${mid.x} ${mid.y} ${mid.z}`)
  await sleep(1500)
  checkBot()
  await withTimeout(bot.waitForChunksToLoad(), 30000, 'chunk load')
  checkBot()

  await cmd('tick freeze')
  if (TICK_RATE > 0) {
    await cmd(`tick rate ${TICK_RATE}`)
    say(`[tick] frozen, accelerated to ${TICK_RATE} TPS`)
  } else {
    say('[tick] frozen')
  }

  const results = []
  // 组合板没有内部状态：放一次板子，后面每个用例只改拉杆即可，省掉上万次
  // setblock。时序板不要开这个开关（`reuseBoard` 默认 false）。
  const reuseBoard = spec.reuseBoard === true
  let placed = 0
  for (const [index, testCase] of spec.cases.entries()) {
    checkBot()
    if (!reuseBoard || index === 0) {
      await clearVolume()
      placed = await placeAll()
    }
    await step(spec.settleTicks ?? 20)
    // Sequential spec: a case is a list of input/advance/expect steps.
    if (Array.isArray(testCase.steps)) {
      const stepResults = []
      const actual = {}
      for (const [si, seqStep] of testCase.steps.entries()) {
        checkBot()
        for (const [name, want] of Object.entries(seqStep.inputs || {})) {
          const def = spec.inputs[name]
          if (!def) throw new Error(`case ${index} step ${si}: unknown input ${name}`)
          await setLever(def.pos, Boolean(want))
        }
        await step(seqStep.ticks ?? spec.advanceTicks ?? 10)
        let pass = true
        for (const [name, expected] of Object.entries(seqStep.expect || {})) {
          const def = spec.outputs[name]
          if (!def) throw new Error(`case ${index} step ${si}: unknown output ${name}`)
          const value = await readOutput(def)
          actual[name] = value
          if (value !== expected) pass = false
        }
        stepResults.push({ step: si, inputs: seqStep.inputs || {}, actual: { ...actual }, pass })
        say(
          `[step] #${index}.${si} ${JSON.stringify(seqStep.inputs || {})} -> ` +
            `${JSON.stringify(actual)}${pass ? '' : ' FAIL'}`
        )
        if (!pass) break
      }
      const pass = stepResults.length === testCase.steps.length && stepResults.every((s) => s.pass)
      results.push({ case: index, actual, pass, placed })
      say(`[case] #${index} ${pass ? 'PASS' : 'FAIL'}`)
      continue
    }
    for (const [name, def] of Object.entries(spec.inputs || {})) {
      const want = testCase.inputs[name]
      if (want === undefined) throw new Error(`case ${index} missing input ${name}`)
      await setLever(def.pos, Boolean(want))
    }
    await step(spec.advanceTicks ?? 10)

    const actual = {}
    const mismatches = []
    for (const [name, def] of Object.entries(spec.outputs || {})) {
      const value = await readOutput(def)
      const expected = testCase.expect[name]
      actual[name] = value
      if (value !== expected) mismatches.push({ name, expected, actual: value })
    }
    const pass = mismatches.length === 0
    results.push({ case: index, inputs: testCase.inputs, actual, pass, placed })
    say(
      `[case] #${index} ${JSON.stringify(testCase.inputs)} -> ${JSON.stringify(actual)}` +
        `${pass ? ' PASS' : ` FAIL ${JSON.stringify(mismatches)}`}`
    )
  }

  const passed = results.filter((r) => r.pass).length
  const ok = results.length > 0 && passed === results.length
  say(`[result] ${ok ? 'PASS' : 'FAIL'} ${passed}/${results.length}`)
  say(`[json] ${JSON.stringify({ name: spec.name, passed, total: results.length, ok })}`)
  return ok ? 0 : 1
}

;(async () => {
  let exitCode = 2
  try {
    exitCode = await main()
  } catch (e) {
    say('[fatal]', e.stack || e.message)
    exitCode = 2
  } finally {
    // Cleanup is best-effort and bounded: if the server is hung, do not let a
    // long list of RCON timeouts keep the runner alive forever.
    try {
      await withTimeout(cleanup(), 20000, 'cleanup')
    } catch {}
  }
  await sleep(300)
  process.exit(exitCode)
})()
