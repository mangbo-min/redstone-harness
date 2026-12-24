/*
 * Run every spec in specs/ and check the harness verdict itself.
 *
 *   node run_all.js [--keep-server]
 *
 * A spec with "expect": "fail" is a negative control: the circuit is broken
 * on purpose and the harness must report a truth-table mismatch. If a broken
 * circuit ever passes, the harness is not actually testing redstone behaviour.
 *
 * If this script starts MCHPRS itself, it stops that server again before
 * exiting. Pass --keep-server (or RF_KEEP_SERVER=1) to leave it running.
 */

const fs = require('fs')
const net = require('net')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const HOST = process.env.MCHPRS_HOST || '127.0.0.1'
const PORT = Number(process.env.MCHPRS_PORT || 25565)
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[fatal] invalid MCHPRS_PORT: ${process.env.MCHPRS_PORT}`)
  process.exit(2)
}
const ROOT = __dirname
const SPEC_DIR = path.join(ROOT, 'specs')
const KEEP_SERVER =
  process.env.RF_KEEP_SERVER === '1' || process.argv.includes('--keep-server')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let spawnedServer = null

function stopSpawnedServer() {
  if (!spawnedServer || KEEP_SERVER) return
  const pid = spawnedServer.pid
  spawnedServer = null
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 10000,
      })
    } else {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {
        process.kill(pid, 'SIGTERM')
      }
    }
  } catch {
    // The server may already have exited; nothing left to clean up.
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopSpawnedServer()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  })
}

function probe() {
  return new Promise((resolve) => {
    let done = false
    const socket = net.connect({ host: HOST, port: PORT })
    const finish = (ok) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), 1000)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('close', () => finish(false))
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
  let child
  try {
    child = spawn(exe, [], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    })
  } finally {
    fs.closeSync(log)
  }
  let spawnError = null
  let exitInfo = null
  child.on('error', (err) => {
    spawnError = err
    console.error(`[server] spawn error: ${err.message}`)
  })
  child.on('exit', (code, signal) => {
    exitInfo = signal ? `signal ${signal}` : `exit code ${code}`
  })
  child.unref()
  spawnedServer = child
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    if (spawnError) break
    if (exitInfo) break
    if (await probe()) {
      console.log('[server] ready')
      return
    }
  }
  stopSpawnedServer()
  if (spawnError) throw new Error(`could not start mchprs.exe: ${spawnError.message}`)
  if (exitInfo) {
    throw new Error(`mchprs.exe stopped before listening (${exitInfo}); see server.log`)
  }
  throw new Error('server did not start within 30s')
}

;(async () => {
  let exitCode = 2
  try {
    await ensureServer()
    const files = fs
      .readdirSync(SPEC_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
    if (files.length === 0) throw new Error('no specs found')

    const outcomes = []
    for (const [index, file] of files.entries()) {
      const specPath = path.join(SPEC_DIR, file)
      let spec
      try {
        spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
      } catch (err) {
        throw new Error(`cannot parse spec ${file}: ${err.message}`)
      }
      const expect = spec.expect || 'pass'
      if (expect !== 'pass' && expect !== 'fail') {
        throw new Error(`${file}: expect must be "pass" or "fail", got ${expect}`)
      }
      // Give every spec its own empty patch of the flat world. Reusing one origin
      // lets a large board leave blocks outside the next board's air box, which
      // can couple to an edge and produce flaky results. MCHPRS plots are 512
      // wide; keep 100 blocks of margin so a 250-block board stays inside one
      // plot (pasting across a plot boundary silently loses blocks).
      const origin = `${612 + 512 * (index % 8)},80,${612 + 512 * Math.floor(index / 8)}`
      console.log(`\n===== ${file} (expect ${expect}, origin ${origin}) =====`)
      const run = spawnSync(
        process.execPath,
        [path.join(ROOT, 'run_spec.js'), specPath],
        {
          cwd: ROOT,
          stdio: 'inherit',
          env: { ...process.env, RF_ORIGIN: origin },
          timeout: 600000,
        }
      )
      // run_spec: 0 = matched, 1 = mismatch, 2 = harness error.
      // Treat spawn failure, signal termination and timeout as harness errors.
      const actual =
        !run.error && run.status === 0
          ? 'pass'
          : !run.error && run.status === 1
            ? 'fail'
            : 'error'
      const ok = actual === expect
      outcomes.push({ file, expect, actual, ok })
      if (run.error) {
        console.error(`[spec] ${file}: ${run.error.message}`)
      } else if (run.signal) {
        console.error(`[spec] ${file}: killed by signal ${run.signal}`)
      } else if (run.status !== 0 && run.status !== 1 && run.status !== 2) {
        console.error(`[spec] ${file}: unexpected exit code ${run.status}`)
      }
      console.log(
        `[spec] ${file}: expected ${expect}, got ${actual} -> ${ok ? 'OK' : 'UNEXPECTED'}`
      )
    }

    const bad = outcomes.filter((o) => !o.ok)
    console.log('\n===== summary =====')
    for (const o of outcomes) {
      console.log(
        `${o.ok ? 'OK  ' : 'BAD '} ${o.file.padEnd(28)} expect=${o.expect} actual=${o.actual}`
      )
    }
    console.log(
      `[harness] ${outcomes.length - bad.length}/${outcomes.length} specs behaved as expected`
    )
    exitCode = bad.length === 0 ? 0 : 1
  } catch (err) {
    console.error('[fatal]', err.stack || err.message)
    exitCode = 2
  } finally {
    stopSpawnedServer()
  }
  process.exit(exitCode)
})()
