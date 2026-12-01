// Minimal Source RCON client (no external dependencies).
// Protocol: [int32 LE length][int32 LE id][int32 LE type][payload][0][0]
// type 3 = login, 2 = command, 0 = response.

const net = require('net')

class Rcon {
  constructor({ host = '127.0.0.1', port = 25575, password }) {
    this.host = host
    this.port = port
    this.password = password
    this._id = 1
    this._buf = Buffer.alloc(0)
    this._pending = new Map()
    this._sock = null
  }

  connect() {
    return new Promise((resolve, reject) => {
      this._sock = net.createConnection({ host: this.host, port: this.port }, () => {
        this._login().then(resolve, reject)
      })
      this._sock.on('data', (d) => this._onData(d))
      this._sock.on('error', reject)
    })
  }

  _sendRaw(type, body, id) {
    const payload = Buffer.from(body, 'utf8')
    const len = 4 + 4 + payload.length + 2
    const buf = Buffer.alloc(4 + len)
    buf.writeInt32LE(len, 0)
    buf.writeInt32LE(id, 4)
    buf.writeInt32LE(type, 8)
    payload.copy(buf, 12)
    buf.writeInt8(0, 12 + payload.length)
    buf.writeInt8(0, 13 + payload.length)
    this._sock.write(buf)
  }

  _login() {
    return new Promise((resolve, reject) => {
      const id = this._id++
      this._loginReject = reject
      const timer = setTimeout(() => reject(new Error('rcon login timeout')), 5000)
      this._pending.set(id, {
        resolve: (body) => {
          clearTimeout(timer)
          resolve(body)
        },
      })
      this._sendRaw(3, this.password, id)
    })
  }

  send(command) {
    return new Promise((resolve, reject) => {
      const id = this._id++
      const timer = setTimeout(() => {
        this._pending.delete(id)
        reject(new Error(`rcon timeout: ${command}`))
      }, 15000)
      this._pending.set(id, {
        resolve: (body) => {
          clearTimeout(timer)
          resolve(body)
        },
      })
      this._sendRaw(2, command, id)
    })
  }

  _onData(data) {
    this._buf = Buffer.concat([this._buf, data])
    while (this._buf.length >= 4) {
      const len = this._buf.readInt32LE(0)
      if (this._buf.length < 4 + len) break
      const pkt = this._buf.subarray(4, 4 + len)
      this._buf = this._buf.subarray(4 + len)
      const id = pkt.readInt32LE(0)
      const type = pkt.readInt32LE(4)
      const body = pkt.subarray(8, pkt.length - 2).toString('utf8')
      const pending = this._pending.get(id)
      if (pending) {
        this._pending.delete(id)
        pending.resolve(body)
      } else if (type === 2 && id === -1 && this._loginReject) {
        this._loginReject(new Error('rcon authentication failed'))
      }
    }
  }

  close() {
    if (this._sock) this._sock.end()
  }
}

module.exports = { Rcon }
