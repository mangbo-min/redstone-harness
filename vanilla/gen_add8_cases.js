/*
 * Fill the curated 64-case acceptance set for the 8-bit adder spec.
 *
 * The compiler emits every case for designs with at most 12 inputs, but a
 * 17-input adder has 131072 combinations. This script leaves the geometry and
 * I/O positions from physical_from_dsl untouched and replaces `cases` with 64
 * representative ones: all-zero/all-one boundaries, walking ones, carry chains,
 * alternating bit patterns, and 16 deterministic pseudo-random operands.
 *
 *   node vanilla/gen_add8_cases.js specs/auto_add8.json
 */

const fs = require('fs')

const specPath = process.argv[2] || 'specs/auto_add8.json'
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'))
for (const name of ['a[0]', 'b[0]', 'cin[0]', 'sum[0]', 'cout[0]']) {
  if (!spec.inputs[name] && !spec.outputs[name]) {
    throw new Error(`${specPath}: not an adder8 spec (missing ${name})`)
  }
}

const cases = []
const seen = new Set()
function addCase(a, b, cin) {
  const key = `${a},${b},${cin}`
  if (seen.has(key)) return
  seen.add(key)
  const total = a + b + cin
  const inputs = {}
  const expect = {}
  for (let i = 0; i < 8; i++) {
    inputs[`a[${i}]`] = Boolean((a >> i) & 1)
    inputs[`b[${i}]`] = Boolean((b >> i) & 1)
    expect[`sum[${i}]`] = Boolean((total >> i) & 1)
  }
  inputs['cin[0]'] = Boolean(cin)
  expect['cout[0]'] = Boolean((total >> 8) & 1)
  cases.push({ inputs, expect })
}

// 0/255 boundaries with and without carry in.
for (const [a, b, cin] of [
  [0, 0, 0],
  [0, 0, 1],
  [255, 0, 0],
  [255, 0, 1],
  [0, 255, 0],
  [0, 255, 1],
  [255, 255, 0],
  [255, 255, 1],
]) {
  addCase(a, b, cin)
}
// Single-bit operands in each bit position, plus carry in.
for (let i = 0; i < 8; i++) {
  addCase(1 << i, 0, 0)
  addCase(0, 1 << i, 0)
  addCase(1 << i, 0, 1)
}
// Longest carry chains and the 7/8-bit boundary.
for (const [a, b, cin] of [
  [255, 1, 0],
  [1, 255, 0],
  [255, 1, 1],
  [1, 255, 1],
  [127, 1, 0],
  [128, 128, 1],
  [0x7f, 0x80, 1],
  [0x80, 0x80, 0],
]) {
  addCase(a, b, cin)
}
// Alternating and nibble-swapped patterns.
for (const [a, b, cin] of [
  [0xaa, 0x55, 0],
  [0xaa, 0x55, 1],
  [0x55, 0xaa, 0],
  [0x55, 0xaa, 1],
  [0x0f, 0xf0, 0],
  [0x0f, 0xf0, 1],
  [0xf0, 0x0f, 0],
  [0xf0, 0x0f, 1],
]) {
  addCase(a, b, cin)
}
// Deterministic pseudo-random operands for the remaining slots.
let state = 0x12345678
const next = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state
}
while (cases.length < 64) {
  addCase(next() & 255, next() & 255, next() & 1)
}

spec.cases = cases
fs.writeFileSync(specPath, JSON.stringify(spec, null, 2) + '\n')
console.log(`${specPath}: wrote ${cases.length} cases`)
