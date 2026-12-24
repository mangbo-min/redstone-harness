/*
 * Reusable MCHPRS + mineflayer harness.
 *
 *   node run_spec.js specs/and2.json
 *
 * Exit codes: 0 = truth table matched, 1 = mismatch, 2 = harness error.
 * The spec file describes one circuit: the schematic, its input/output
 * coordinates (relative to the paste origin), and the expected truth table.
 */

const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')

const HOST = process.env.MCHPRS_HOST || '127.0.0.1'
const PORT = Number(process.env.MCHPRS_PORT || 25565)
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[fatal] invalid MCHPRS_PORT: ${process.env.MCHPRS_PORT}`)
  process.exit(2)
}
const SPEC_PATH = process.argv[2]
if (!SPEC_PATH) {
  console.error('usage: node run_spec.js <spec.json>')
  process.exit(2)
}

let spec
try {
  spec = JSON.parse(fs.readFileSync(path.resolve(SPEC_PATH), 'utf8'))
} catch (e) {
  console.error(`[fatal] cannot read spec ${SPEC_PATH}: ${e.message}`)
  process.exit(2)
}
if (!spec || typeof spec.schematic !== 'string' || !Array.isArray(spec.cases) || spec.cases.length === 0) {
  console.error('[fatal] spec must contain a schematic path and at least one case')
  process.exit(2)
}
const schemPath = path.isAbsolute(spec.schematic)
  ? spec.schematic
  : path.join(__dirname, 'schems', spec.schematic)
if (!fs.existsSync(schemPath)) {
  console.error(`[fatal] schematic not found: ${schemPath}`)
  process.exit(2)
}
const schemName = path.basename(schemPath)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const boolOf = (v) => v === true || v === 'true'
const withTimeout = (promise, ms, label) => {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const say = (...a) => console.log(a.join(' '))
let fatalError = null
let quitting = false
const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: `RF${Date.now().toString(36).slice(-10)}`.slice(0, 16),
  version: '1.20.4',
  auth: 'offline',
})

bot.on('message', (m) => say('[chat]', m.toString()))
bot.on('kicked', (r) => {
  const reason = JSON.stringify(r)
  say('[kicked]', reason)
  if (!quitting) fatalError = new Error(`bot kicked: ${reason}`)
})
bot.on('error', (e) => {
  say('[error]', e.stack || e.message)
  if (!quitting) fatalError = e
})
bot.on('end', () => {
  if (!quitting && !fatalError) fatalError = new Error('bot disconnected')
})

function checkBot() {
  if (fatalError) throw fatalError
}

async function shutdown() {
  if (quitting) return
  quitting = true
  try {
    bot.quit()
  } catch {}
}

async function waitGround(ms = 15000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    checkBot()
    if (bot.entity && bot.entity.onGround) return true
    await sleep(100)
  }
  return false
}

function blockAt(base, pos) {
  return bot.blockAt(base.offset(pos[0], pos[1], pos[2]))
}

function readValue(block, type) {
  if (!block) return null
  const p = block.getProperties ? block.getProperties() : {}
  switch (type) {
    // A block whose chunk has not reached the client yet is reported as air
    // with no properties. Return null (not false) so readOutput keeps waiting
    // instead of silently reading a stale "off".
    case 'lit':
      return p.lit === undefined ? null : boolOf(p.lit)
    case 'powered':
      return p.powered === undefined ? null : boolOf(p.powered)
    case 'power':
      return p.power === undefined ? null : Number(p.power)
    case 'block':
      return block.name.replace(/^minecraft:/, '')
    default:
      throw new Error(`unknown output type: ${type}`)
  }
}

async function readOutput(base, name, def) {
  // Allow up to 3 s: after a padded clear + teleport the client may need to
  // re-receive the plot chunks before block properties become visible.
  for (let i = 0; i < 30; i++) {
    checkBot()
    const v = readValue(blockAt(base, def.pos), def.type)
    if (v !== null) return v
    await sleep(100)
  }
  throw new Error(`output ${name} not loaded at ${JSON.stringify(def.pos)}`)
}

async function setInput(base, name, def, desired) {
  checkBot()
  if (def.type !== 'lever') throw new Error(`unsupported input type: ${def.type}`)
  const block = blockAt(base, def.pos)
  if (!block) throw new Error(`input ${name} not loaded at ${JSON.stringify(def.pos)}`)
  const props = block.getProperties ? block.getProperties() : {}
  if (props.powered === undefined) throw new Error(`input ${name} is not a lever at ${JSON.stringify(def.pos)}`)
  const current = boolOf(props.powered)
  if (current === desired) return
  await withTimeout(bot.activateBlock(block), 5000, `activate input ${name}`)
  // The client cache can lag behind the server right after a paste. Poll for
  // the new state instead of reading once 150 ms later and giving up.
  let after = current
  for (let i = 0; i < 15; i++) {
    await sleep(100)
    checkBot()
    const now = blockAt(base, def.pos)
    const nowProps = now && now.getProperties ? now.getProperties() : {}
    after = boolOf(nowProps.powered)
    if (after === desired) return
  }
  throw new Error(`failed to set ${name}: wanted ${desired}, got ${after}`)
}

async function paste(base, settleTicks) {
  checkBot()
  bot.chat('//paste -u')
  await sleep(1200)
  try {
    await withTimeout(bot.waitForChunksToLoad(), 8000, 'chunk load')
  } catch {}
  checkBot()
  if (settleTicks > 0) {
    bot.chat(`/radvance ${settleTicks}`)
    await sleep(500)
  }
}

;(async () => {
  let code = 2
  try {
  await new Promise((resolve, reject) => {
    let done = false
    const finish = (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      bot.removeListener('login', onLogin)
      bot.removeListener('kicked', onKicked)
      bot.removeListener('error', onError)
      bot.removeListener('end', onEnd)
      if (err) reject(err)
      else resolve()
    }
    const onLogin = () => finish()
    const onKicked = (r) => finish(new Error(`kicked during login: ${JSON.stringify(r)}`))
    const onError = (e) => finish(e)
    const onEnd = () => finish(new Error('connection closed during login'))
    const timer = setTimeout(() => finish(new Error('login timeout')), 20000)
    bot.once('login', onLogin)
    bot.once('kicked', onKicked)
    bot.once('error', onError)
    bot.once('end', onEnd)
  })
  await sleep(1500)
  checkBot()
  bot.chat('/rtps 0')
  bot.chat('/gamemode creative')
  await sleep(300)
  const originRaw =
    process.env.RF_ORIGIN ||
    (Array.isArray(spec.origin) ? spec.origin.join(',') : null)
  if (originRaw) {
    // Large auto-generated boards exceed MCHPRS's default plot region; a spec
    // can pin a clean origin instead. Coordinates are absolute.
    const parts = originRaw.split(',').map(Number)
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
      throw new Error(`invalid origin: ${originRaw}`)
    }
    const [x, y, z] = parts
    bot.chat(`/tp ${x} ${y} ${z}`)
  } else {
    bot.chat('/plot middle')
  }
  await sleep(500)
  if (!(await waitGround())) throw new Error('bot never reached the ground')

  const base = bot.entity.position.floored()
  say(`[base] ${base}`)

  bot.chat(`//load ${schemName}`)
  await sleep(800)
  await paste(base, spec.settleTicks ?? 20)

  const results = []
  for (const [index, testCase] of (spec.cases || []).entries()) {
    checkBot()
    // Reset by re-pasting: the schematic includes air, so it clears its own
    // volume. run_all gives every spec a fresh origin; avoid reusing one
    // origin for boards of different sizes, or stale neighbours can couple.
    if (index > 0 && spec.resetEachCase !== false) {
      await paste(base, spec.settleTicks ?? 20)
    }
    // Sequential spec: a case is a list of input/advance/expect steps.
    if (Array.isArray(testCase.steps)) {
      const stepResults = []
      const actual = {}
      for (const [si, step] of testCase.steps.entries()) {
        checkBot()
        for (const [name, want] of Object.entries(step.inputs || {})) {
          const def = spec.inputs[name]
          if (!def) throw new Error(`case ${index} step ${si}: unknown input ${name}`)
          await setInput(base, name, def, Boolean(want))
        }
        const ticks = step.ticks ?? spec.advanceTicks ?? 10
        bot.chat(`/radvance ${ticks}`)
        await sleep(500)
        let pass = true
        for (const [name, expected] of Object.entries(step.expect || {})) {
          const def = spec.outputs[name]
          if (!def) throw new Error(`case ${index} step ${si}: unknown output ${name}`)
          const value = await readOutput(base, name, def)
          actual[name] = value
          if (value !== expected) pass = false
        }
        stepResults.push({ step: si, inputs: step.inputs || {}, actual: { ...actual }, pass })
        say(
          `[step] #${index}.${si} ${JSON.stringify(step.inputs || {})} -> ` +
            `${JSON.stringify(actual)}${pass ? '' : ' FAIL'}`
        )
        if (!pass) break
      }
      const pass = stepResults.length === testCase.steps.length && stepResults.every((s) => s.pass)
      results.push({ case: index, actual, pass })
      say(`[case] #${index} ${pass ? 'PASS' : 'FAIL'}`)
      continue
    }
    for (const [name, def] of Object.entries(spec.inputs || {})) {
      const want = testCase.inputs[name]
      if (want === undefined) throw new Error(`case ${index} missing input ${name}`)
      await setInput(base, name, def, Boolean(want))
    }
    const ticks = spec.advanceTicks ?? 10
    bot.chat(`/radvance ${ticks}`)
    await sleep(500)

    const actual = {}
    const mismatches = []
    for (const [name, def] of Object.entries(spec.outputs || {})) {
      const value = await readOutput(base, name, def)
      const expected = testCase.expect[name]
      actual[name] = value
      if (value !== expected) mismatches.push({ name, expected, actual: value })
    }
    const pass = mismatches.length === 0
    results.push({ case: index, inputs: testCase.inputs, actual, pass })
    say(
      `[case] #${index} ${JSON.stringify(testCase.inputs)} -> ${JSON.stringify(actual)}` +
        `${pass ? ' PASS' : ` FAIL ${JSON.stringify(mismatches)}`}`
    )
  }

  const passed = results.filter((r) => r.pass).length
  const ok = results.length > 0 && passed === results.length
  say(`[result] ${ok ? 'PASS' : 'FAIL'} ${passed}/${results.length}`)
  say(`[json] ${JSON.stringify({ name: spec.name, passed, total: results.length, ok })}`)
  code = ok ? 0 : 1
  } catch (e) {
    say('[fatal]', e.stack || e.message)
    code = 2
  } finally {
    await shutdown()
  }
  setTimeout(() => process.exit(code), 300)
})()
