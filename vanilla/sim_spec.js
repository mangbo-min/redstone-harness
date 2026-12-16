// 离线稳态红石求值器（诊断用，不参与验收）。
//
// 只覆盖 RedForge 物理板用到的方块：红石线、中继器、墙火把、石头、拉杆、
// 红石块、红石灯。语义按原版稳态近似：
//   * 红石线功率 = max(邻线功率 - 1, 电源 15)；
//   * 中继器=输入侧（facing 方向）红石线功率 >= 1；
//   * 墙火把 = 附着方块未被强充能；
//   * 红石灯 = 相邻红石线功率 >= 1。
// 与物理构建器使用的连通规则（同层 4 邻 + 斜向换层）一致。
const path = require('path')
const { loadSchematic } = require('./schem')

const DX = { east: 1, west: -1, north: 0, south: 0 }
const DZ = { east: 0, west: 0, north: -1, south: 1 }
const OPP = { east: 'west', west: 'east', north: 'south', south: 'north' }
const SOLID = new Set(['stone', 'redstone_block', 'redstone_lamp'])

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

// 预计算：红石线邻接表（含换层），中继器两端，火把输出格与附着块，拉杆邻格。
function buildGraph(model) {
  const { map, at } = model
  const dusts = []
  const repeaters = []
  const torches = []
  const levers = []
  const blocks = []
  const lamps = []
  for (const b of map.values()) {
    const k = `${b.x},${b.y},${b.z}`
    if (b.name === 'redstone_wire') dusts.push(k)
    else if (b.name === 'repeater') repeaters.push(k)
    else if (b.name === 'redstone_wall_torch' || b.name === 'redstone_torch') torches.push(k)
    else if (b.name === 'lever') levers.push(k)
    else if (b.name === 'redstone_block') blocks.push(k)
    else if (b.name === 'redstone_lamp') lamps.push(k)
  }
  const isSolid = (x, y, z) => SOLID.has(at(x, y, z)?.name)
  const isDust = (x, y, z) => at(x, y, z)?.name === 'redstone_wire'

  const dustNeighbors = new Map()
  for (const k of dusts) {
    const [x, y, z] = k.split(',').map(Number)
    const out = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx
      const nz = z + dz
      if (isDust(nx, y, nz)) out.push(`${nx},${y},${nz}`)
      // 本线在下，斜向上
      if (isDust(nx, y + 1, nz) && isSolid(nx, y, nz) && !isSolid(x, y + 1, z)) {
        out.push(`${nx},${y + 1},${nz}`)
      }
      // 本线在上，斜向下
      if (y > 0 && isDust(nx, y - 1, nz) && isSolid(x, y - 1, z) && !isSolid(nx, y, nz)) {
        out.push(`${nx},${y - 1},${nz}`)
      }
    }
    dustNeighbors.set(k, out)
  }

  // 中继器：facing 指向输入侧，输出在反向。
  const rep = new Map()
  for (const k of repeaters) {
    const [x, y, z] = k.split(',').map(Number)
    const f = at(x, y, z).props.facing
    const dx = DX[f]
    const dz = DZ[f]
    rep.set(k, {
      back: `${x + dx},${y},${z + dz}`,
      front: `${x - dx},${y},${z - dz}`,
      facing: f,
    })
  }

  // 火把：facing 指向输出方向，附着块在反向。
  const tor = new Map()
  for (const k of torches) {
    const [x, y, z] = k.split(',').map(Number)
    const f = at(x, y, z).props.facing
    const dx = DX[f]
    const dz = DZ[f]
    tor.set(k, {
      out: `${x + dx},${y},${z + dz}`,
      attach: `${x - dx},${y},${z - dz}`,
    })
  }

  const leverAdj = new Map()
  for (const k of levers) {
    const [x, y, z] = k.split(',').map(Number)
    const out = []
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (isDust(x + dx, y, z + dz)) out.push(`${x + dx},${y},${z + dz}`)
    }
    leverAdj.set(k, out)
  }

  // 红石块：四邻红石线。
  const blockAdj = new Map()
  for (const k of blocks) {
    const [x, y, z] = k.split(',').map(Number)
    blockAdj.set(k, [`${x + 1},${y},${z}`, `${x - 1},${y},${z}`, `${x},${y},${z + 1}`, `${x},${y},${z - 1}`])
  }

  return { dusts, dustNeighbors, rep, tor, leverAdj, blockAdj, lamps, at }
}

function evaluate(model, graph, inputOn, maxOuter = 200) {
  const { rep, tor, leverAdj, blockAdj, dustNeighbors, lamps, at } = graph
  const dustPower = new Map(graph.dusts.map((k) => [k, 0]))
  const repOn = new Map([...rep.keys()].map((k) => [k, false]))
  const torchOn = new Map([...tor.keys()].map((k) => [k, true]))

  const dustSettle = () => {
    for (let iter = 0; iter < 400; iter++) {
      let changed = false
      for (const k of graph.dusts) {
        const [x, y, z] = k.split(',').map(Number)
        let p = 0
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const n = at(x + dx, y, z + dz)
          if (!n) continue
          if (n.name === 'lever' && inputOn.get(`${n.x},${n.y},${n.z}`)) p = 15
          if (n.name === 'redstone_block') p = 15
          if (n.name === 'repeater' && repOn.get(`${n.x},${n.y},${n.z}`)) {
            const r = rep.get(`${n.x},${n.y},${n.z}`)
            if (r.front === k) p = 15
          }
          if ((n.name === 'redstone_wall_torch' || n.name === 'redstone_torch') && torchOn.get(`${n.x},${n.y},${n.z}`)) {
            const t = tor.get(`${n.x},${n.y},${n.z}`)
            if (t.out === k) p = 15
          }
        }
        for (const nb of dustNeighbors.get(k)) {
          const q = dustPower.get(nb) - 1
          if (q > p) p = q
        }
        if (p > 15) p = 15
        if (p < 0) p = 0
        if (p !== dustPower.get(k)) {
          dustPower.set(k, p)
          changed = true
        }
      }
      if (!changed) return true
    }
    return false
  }

  for (let outer = 0; outer < maxOuter; outer++) {
    if (!dustSettle()) return { error: 'dust did not settle', dustPower }
    let changed = false
    for (const k of rep.keys()) {
      const back = rep.get(k).back
      const on = (dustPower.get(back) ?? 0) >= 1
      if (on !== repOn.get(k)) {
        repOn.set(k, on)
        changed = true
      }
    }
    for (const k of tor.keys()) {
      const attach = tor.get(k).attach
      // 附着块是否被中继器强充能
      const [ax, ay, az] = attach.split(',').map(Number)
      let powered = false
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = at(ax + dx, ay, az + dz)
        if (!n || n.name !== 'repeater') continue
        const r = rep.get(`${n.x},${n.y},${n.z}`)
        if (r.front === attach && repOn.get(`${n.x},${n.y},${n.z}`)) powered = true
      }
      if (powered === torchOn.get(k)) {
        torchOn.set(k, !powered)
        changed = true
      }
    }
    if (!changed) {
      return { dustPower, repOn, torchOn, converged: true }
    }
  }
  return { error: 'outer loop did not converge', dustPower, repOn, torchOn }
}

function lampLit(model, graph, result, pos) {
  const { dustPower, repOn } = result
  const [x, y, z] = pos
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const k = `${x + dx},${y},${z + dz}`
    if ((dustPower.get(k) ?? 0) >= 1) return true
    const r = graph.rep.get(k)
    if (r && r.front === `${x},${y},${z}` && repOn.get(k)) return true
  }
  const below = graph.at(x, y - 1, z)
  if (below && below.name === 'redstone_block') return true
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
    if (process.env.DUMP_CASE === String(ci) && process.env.DUMP_BOX) {
      const [dz1, dz2, dx1, dx2, dy1, dy2] = process.env.DUMP_BOX.split(',').map(Number)
      for (let y = dy1; y <= dy2; y++) {
        for (let z = dz1; z <= dz2; z++) {
          const parts = []
          for (let x = dx1; x <= dx2; x++) {
            const k = `${x},${y},${z}`
            const b = graph.at(x, y, z)
            if (!b) continue
            if (b.name === 'redstone_wire') parts.push(`${x}:w${res.dustPower.get(k)}`)
            else if (b.name === 'repeater') parts.push(`${x}:R(${b.props.facing})${res.repOn.get(k) ? '1' : '0'}`)
            else if (b.name === 'stone') parts.push(`${x}:s`)
            else if (b.name === 'redstone_lamp') parts.push(`${x}:L`)
            else if (b.name === 'redstone_wall_torch') parts.push(`${x}:t`)
            else parts.push(`${x}:${b.name[0]}`)
          }
          console.log(`SIM y=${y} z=${z}: ${parts.join(' ')}`)
        }
      }
    }
    const actual = {}
    const bad = []
    for (const [name, def] of Object.entries(spec.outputs)) {
      const v = lampLit(model, graph, res, def.pos)
      actual[name] = v
      if (v !== c.expect[name]) bad.push(`${name}: want ${c.expect[name]} got ${v}`)
    }
    if (bad.length === 0) pass++
    const bits = Object.keys(actual).map((k) => (actual[k] ? 1 : 0)).join('')
    console.log(`[case] #${ci} lamps=${bits} ${bad.length ? 'FAIL ' + bad.join('; ') : 'PASS'}`)
  }
  console.log(`[result] ${pass}/${spec.cases.length}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
