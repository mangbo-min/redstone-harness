/*
 * Run every spec in specs/ and check the harness verdict itself.
 *
 *   node run_all.js
 *
 * A spec with "expect": "fail" is a negative control: the circuit is broken
 * on purpose and the harness must report a truth-table mismatch. If a broken
 * circuit ever passes, the harness is not actually testing redstone behaviour.
 */

const fs = require('fs')
const net = require('net')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const HOST = process.env.MCHPRS_HOST || '127.0.0.1'
const PORT = Number(process.env.MCHPRS_PORT || 25565)
const ROOT = __dirname
const SPEC_DIR = path.join(ROOT, 'specs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function probe() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port: PORT })
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(1000)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function ensureServer() {
  if (await probe()) {
    console.log(`[server] already listening on ${HOST}:${PORT}`)
    return
  }
  const exe = path.join(ROOT, 'mchprs.exe')
  if (!fs.existsSync(exe)) throw new Error(`mchprs.exe not found at ${exe}`)
  console.log('[server] starting mchprs.exe')
  const log = fs.openSync(path.join(ROOT, 'server.log'), 'a')
  const child = spawn(exe, [], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    if (await probe()) {
      console.log('[server] ready')
      return
    }
  }
  throw new Error('server did not start within 30s')
}

;(async () => {
  await ensureServer()
  const files = fs
    .readdirSync(SPEC_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
  if (files.length === 0) throw new Error('no specs found')

  const outcomes = []
  for (const [index, file] of files.entries()) {
    const specPath = path.join(SPEC_DIR, file)
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
    const expect = spec.expect || 'pass'
    // Give every spec its own empty patch of the flat world. Reusing one origin
    // lets a large board leave blocks outside the next board's air box, which
    // can couple to an edge and produce flaky results. MCHPRS plots are 512
    // wide; keep 100 blocks of margin so a 250-block board stays inside one
    // plot (pasting across a plot boundary silently loses blocks).
    const origin = `${612 + 512 * (index % 8)},80,${612 + 512 * Math.floor(index / 8)}`
    console.log(`\n===== ${file} (expect ${expect}, origin ${origin}) =====`)
    const r = spawnSync(process.execPath, [path.join(ROOT, 'run_spec.js'), specPath], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, RF_ORIGIN: origin },
    })
    // run_spec: 0 = matched, 1 = mismatch, 2 = harness error.
    const actual = r.status === 0 ? 'pass' : r.status === 1 ? 'fail' : 'error'
    const ok = actual === expect
    outcomes.push({ file, expect, actual, ok })
    console.log(`[spec] ${file}: expected ${expect}, got ${actual} -> ${ok ? 'OK' : 'UNEXPECTED'}`)
  }

  const bad = outcomes.filter((o) => !o.ok)
  console.log('\n===== summary =====')
  for (const o of outcomes) {
    console.log(`${o.ok ? 'OK  ' : 'BAD '} ${o.file.padEnd(28)} expect=${o.expect} actual=${o.actual}`)
  }
  console.log(`[harness] ${outcomes.length - bad.length}/${outcomes.length} specs behaved as expected`)
  process.exit(bad.length === 0 ? 0 : 1)
})().catch((e) => {
  console.error('[fatal]', e.stack || e.message)
  process.exit(2)
})
