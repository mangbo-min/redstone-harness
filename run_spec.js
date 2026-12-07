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
const SPEC_PATH = process.argv[2]
if (!SPEC_PATH) {
  console.error('usage: node run_spec.js <spec.json>')
  process.exit(2)
}

const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'))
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

const say = (...a) => console.log(a.join(' '))
const bot = mineflayer.createBot({
  host: HOST,
  port: PORT,
  username: `RF${Date.now().toString(36).slice(-10)}`.slice(0, 16),
  version: '1.20.4',
  auth: 'offline',
})

bot.on('message', (m) => say('[chat]', m.toString()))
bot.on('kicked', (r) => say('[kicked]', JSON.stringify(r)))
bot.on('error', (e) => say('[error]', e.stack || e.message))

async function waitGround(ms = 15000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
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
    const v = readValue(blockAt(base, def.pos), def.type)
    if (v !== null) return v
    await sleep(100)
  }
  return null
}

async function setInput(base, name, def, desired) {
  if (def.type !== 'lever') throw new Error(`unsupported input type: ${def.type}`)
  const block = blockAt(base, def.pos)
  if (!block) throw new Error(`input ${name} not loaded at ${def.pos}`)
  const current = boolOf(block.getProperties().powered)
  if (current === desired) return
  await bot.activateBlock(block)
  // The client cache can lag behind the server right after a paste. Poll for
  // the new state instead of reading once 150 ms later and giving up.
  let after = current
  for (let i = 0; i < 15; i++) {
    await sleep(100)
    after = boolOf(blockAt(base, def.pos).getProperties().powered)
    if (after === desired) return
  }
  throw new Error(`failed to set ${name}: wanted ${desired}, got ${after}`)
}

async function paste(base, settleTicks) {
  bot.chat('//paste -u')
  await sleep(1200)
  try {
    await bot.waitForChunksToLoad()
  } catch {}
  if (settleTicks > 0) {
    bot.chat(`/radvance ${settleTicks}`)
    await sleep(500)
  }
}

;(async () => {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('login timeout')), 20000)
    bot.once('login', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  await sleep(1500)
  bot.chat('/rtps 0')
  bot.chat('/gamemode creative')
  await sleep(300)
  const originRaw =
    process.env.RF_ORIGIN ||
    (Array.isArray(spec.origin) ? spec.origin.join(',') : null)
  if (originRaw) {
    // Large auto-generated boards exceed MCHPRS's default plot region; a spec
    // can pin a clean origin instead. Coordinates are absolute.
    const [x, y, z] = originRaw.split(',').map(Number)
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

  bot.quit()
  setTimeout(() => process.exit(ok ? 0 : 1), 300)
})().catch((e) => {
  say('[fatal]', e.stack || e.message)
  process.exit(2)
})
