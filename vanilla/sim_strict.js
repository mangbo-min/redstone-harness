// 更严格的原版稳态求值器（诊断用，不参与验收）。
//
// 与 sim_spec.js 的差别（都只做稳态组合逻辑，不跑时序）：
//   1. 中继器锁定：侧向有中继器指向它时，输出被冻结；
//   2. 强充能：被点亮中继器指向的实体方块会强充能，四邻红石线 +15、
//      四邻红石灯点亮、附着其上的墙火把熄灭。
// 可用 `SIM_LOCK=0` / `SIM_STRONG=0` 关掉对应语义做对照。
//
// 用法: node vanilla/sim_strict.js specs/auto_seven_seg.json
const path = require('path')
const { loadSchematic } = require('./schem')

const DX = { east: 1, west: -1, north: 0, south: 0 }
const DZ = { east: 0, west: 0, north: -1, south: 1 }
const PERP = {
  east: ['north', 'south'],
  west: ['north', 'south'],
  north: ['east', 'west'],
  south: ['east', 'west'],
}
const SOLID = new Set(['stone', 'redstone_lamp', 'redstone_block'])
const USE_LOCK = process.env.SIM_LOCK !== '0'
const USE_STRONG = process.env.SIM_STRONG !== '0'

function parse(state) {
  const m = state.match(/minecraft:([a-z_]+)(?:\[([^\]]*)\])?/)
  const name = m[1]
  const props = {}
  if (m[2]) {
    for (const kv of m[2].split(',')) {
      const [k, v] = kv.split('=')
      props[k] = v
    }
  }
  return { name, props }
}

function buildModel(schem) {
  const map = new Map()
  for (const b of schem.blocks) {
    const p = parse(b.state)
    if (p.name === 'air') continue
    map.set(`${b.x},${b.y},${b.z}`, { ...p, x: b.x, y: b.y, z: b.z })
  }
  const at = (x, y, z) => map.get(`${x},${y},${z}`)
  return { map, at }
}

function buildGraph(model) {
  const { map, at } = model
  const dusts = []
  const repeaters = []
  const torches = []
  const lamps = []
  for (const b of map.values()) {
    const k = `${b.x},${b.y},${b.z}`
    if (b.name === 'redstone_wire') dusts.push(k)
    else if (b.name === 'repeater') repeaters.push(k)
    else if (b.name === 'redstone_wall_torch' || b.name === 'redstone_torch') torches.push(k)
    else if (b.name === 'redstone_lamp') lamps.push(k)
  }
  const isSolid = (x, y, z) => SOLID.has(at(x, y, z)?.name)
  const isDust = (x, y, z) => at(x, y, z)?.name === 'redstone_wire'

  const dustNeighbors = new Map()
  for (const k of dusts) {
    const [x, y, z] = k.split(',').map(Number)
    const out = []
    for (const d of ['east', 'west', 'north', 'south']) {
      const nx = x + DX[d]
      const nz = z + DZ[d]
      if (isDust(nx, y, nz)) out.push(`${nx},${y},${nz}`)
      else if (isDust(nx, y + 1, nz) && isSolid(nx, y, nz) && !isSolid(x, y + 1, z)) {
        out.push(`${nx},${y + 1},${nz}`)
      } else if (y > 0 && isDust(nx, y - 1, nz) && isSolid(x, y - 1, z) && !isSolid(nx, y, nz)) {
        out.push(`${nx},${y - 1},${nz}`)
      }
    }
    dustNeighbors.set(k, out)
  }

  const rep = new Map()
  for (const k of repeaters) {
    const [x, y, z] = k.split(',').map(Number)
    const f = at(x, y, z).props.facing
    rep.set(k, {
      back: `${x + DX[f]},${y},${z + DZ[f]}`,
      front: `${x - DX[f]},${y},${z - DZ[f]}`,
      facing: f,
    })
  }

  const tor = new Map()
  for (const k of torches) {
    const [x, y, z] = k.split(',').map(Number)
    const f = at(x, y, z).props.facing
    tor.set(k, {
      out: `${x + DX[f]},${y},${z + DZ[f]}`,
      attach: `${x - DX[f]},${y},${z - DZ[f]}`,
    })
  }

  // 中继器锁定：侧向的中继器输出正指着它。
  const lockedBy = new Map([...rep.keys()].map((k) => [k, []]))
  for (const [k, r] of rep) {
    const [x, y, z] = k.split(',').map(Number)
    for (const d of PERP[r.facing]) {
      const nk = `${x + DX[d]},${y},${z + DZ[d]}`
      const other = rep.get(nk)
      if (other && other.front === k) lockedBy.get(k).push(nk)
    }
  }

  // 预计算每个红石线的邻居（含上下），用于求电源。
  const neighbors = new Map()
  for (const k of dusts) {
    const [x, y, z] = k.split(',').map(Number)
    const out = []
    for (const [dx, dy, dz] of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0, 1, 0],
      [0, -1, 0],
    ]) {
      const n = at(x + dx, y + dy, z + dz)
      if (n) out.push({ n, k: `${x + dx},${y + dy},${z + dz}` })
    }
    neighbors.set(k, out)
  }

  return { dusts, dustNeighbors, neighbors, rep, lockedBy, tor, lamps, at }
}

function evaluate(model, graph, inputOn, maxOuter = 400) {
  const { rep, lockedBy, tor, dustNeighbors, neighbors, at } = graph
  const repOn = new Map([...rep.keys()].map((k) => [k, false]))
  const torchOn = new Map([...tor.keys()].map((k) => [k, true]))
  let strong = new Set()

  const dustPower = () => {
    const power = new Map(graph.dusts.map((k) => [k, 0]))
    const buckets = Array.from({ length: 16 }, () => [])
    for (const k of graph.dusts) {
      let p = 0
      for (const nb of neighbors.get(k)) {
        if (nb.n.name === 'lever' && inputOn.get(nb.k)) p = 15
        if (nb.n.name === 'redstone_block') p = 15
        if (nb.n.name === 'repeater' && repOn.get(nb.k) && rep.get(nb.k).front === k) p = 15
        if (
          (nb.n.name === 'redstone_wall_torch' || nb.n.name === 'redstone_torch') &&
          torchOn.get(nb.k) &&
          tor.get(nb.k).out === k
        ) {
          p = 15
        }
        if (strong.has(nb.k)) p = 15
      }
      if (p > 0) {
        power.set(k, p)
        buckets[p].push(k)
      }
    }
    for (let p = 15; p >= 1; p--) {
      const b = buckets[p]
      while (b.length) {
        const k = b.pop()
        if (power.get(k) !== p) continue
        for (const nb of dustNeighbors.get(k)) {
          if (power.get(nb) < p - 1) {
            power.set(nb, p - 1)
            buckets[p - 1].push(nb)
          }
        }
      }
    }
    return power
  }

  const strongPower = () => {
    if (!USE_STRONG) return new Set()
    const set = new Set()
    for (const [k, r] of rep) {
      if (!repOn.get(k)) continue
      if (SOLID.has(at(...r.front.split(',').map(Number))?.name)) set.add(r.front)
    }
    return set
  }

  let dust = new Map(graph.dusts.map((k) => [k, 0]))
  for (let outer = 0; outer < maxOuter; outer++) {
    strong = strongPower()
    dust = dustPower()
    let changed = false
    for (const k of rep.keys()) {
      if (USE_LOCK && lockedBy.get(k).some((nk) => repOn.get(nk))) continue
      const on = (dust.get(rep.get(k).back) ?? 0) >= 1
      if (on !== repOn.get(k)) {
        repOn.set(k, on)
        changed = true
      }
    }
    for (const k of tor.keys()) {
      const powered = strong.has(tor.get(k).attach)
      if (powered === torchOn.get(k)) {
        torchOn.set(k, !powered)
        changed = true
      }
    }
    if (!changed) {
      strong = strongPower()
      dust = dustPower()
      return { dustPower: dust, repOn, torchOn, strong, converged: true }
    }
  }
  return { error: 'outer loop did not converge', dustPower: dust, repOn, torchOn, strong }
}

function lampLit(model, graph, result, pos) {
  const { dustPower, repOn, strong } = result
  const [x, y, z] = pos
  const self = `${x},${y},${z}`
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const k = `${x + dx},${y},${z + dz}`
    if ((dustPower.get(k) ?? 0) >= 1) return true
    const r = graph.rep.get(k)
    if (r && r.front === self && repOn.get(k)) return true
    if (strong && strong.has(k)) return true
  }
  return false
}

async function main() {
  const specPath = process.argv[2]
  const fs = require('fs')
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
  const schemPath = process.argv[3] || path.join(path.dirname(specPath), '..', 'schems', spec.schematic)
  const schem = await loadSchematic(schemPath)
  const model = buildModel(schem)
  const graph = buildGraph(model)

  let pass = 0
  for (const [ci, c] of spec.cases.entries()) {
    const inputOn = new Map()
    for (const [name, def] of Object.entries(spec.inputs)) {
      inputOn.set(def.pos.join(','), Boolean(c.inputs[name]))
    }
    const res = evaluate(model, graph, inputOn)
    if (res.error) {
      console.log(`[case] #${ci} ERROR ${res.error}`)
      continue
    }
    const actual = {}
    const bad = []
    for (const [name, def] of Object.entries(spec.outputs)) {
      const v = lampLit(model, graph, res, def.pos)
      actual[name] = v
      if (v !== c.expect[name]) bad.push(`${name}: want ${c.expect[name]} got ${v}`)
    }
    if (bad.length === 0) pass++
    const bits = Object.keys(actual)
      .map((k) => (actual[k] ? 1 : 0))
      .join('')
    console.log(`[case] #${ci} lamps=${bits} ${bad.length ? 'FAIL ' + bad.join('; ') : 'PASS'}`)
  }
  console.log(`[result] ${pass}/${spec.cases.length}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
