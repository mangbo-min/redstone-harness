// Minimal Source RCON client (no external dependencies).
// Protocol: [int32 LE length][int32 LE id][int32 LE type][payload][0][0]
// type 3 = login, 2 = command, 0 = response.

const net = require('net')

class Rcon {
  constructor({ host = '127.0.0.1', port = 25575, password } = {}) {
    if (typeof password !== 'string') {
      throw new TypeError('Rcon password must be a string')
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError(`Rcon port is invalid: ${port}`)
    }
    this.host = host
    this.port = port
    this.password = password
    this._id = 1
    this._buf = Buffer.alloc(0)
    this._pending = new Map()
    this._sock = null
    this._connected = false
    this._closed = false
  }

  connect() {
    if (this._closed) return Promise.reject(new Error('rcon is closed'))
    if (this._sock) return Promise.reject(new Error('rcon already connected'))
    return new Promise((resolve, reject) => {
      let settled = false
      const failConnect = (err) => {
        if (settled) return
        settled = true
        clearTimeout(connectTimer)
        this._sock = null
        try {
          socket.destroy()
        } catch {}
        reject(err)
      }
      const socket = net.createConnection({ host: this.host, port: this.port })
      this._sock = socket
      const connectTimer = setTimeout(
        () => failConnect(new Error('rcon connect timeout')),
        10000
      )
      socket.setNoDelay(true)
      socket.on('data', (d) => this._onData(d))
      socket.on('error', (err) => {
        this._connected = false
        const wrapped = new Error(`rcon socket error: ${err.message}`)
        this._rejectAll(wrapped)
        failConnect(wrapped)
      })
      socket.on('close', () => {
        this._connected = false
        const err = new Error('rcon connection closed')
        failConnect(err)
        this._rejectAll(err)
      })
      socket.once('connect', () => {
        clearTimeout(connectTimer)
        this._login().then((value) => {
          if (settled) return
          settled = true
          this._connected = true
          resolve(value)
        }, failConnect)
      })
    })
  }

  _sendRaw(type, body, id) {
    if (!this._sock || this._sock.destroyed) {
      throw new Error('rcon is not connected')
    }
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
      const timer = setTimeout(() => {
        this._pending.delete(id)
        reject(new Error('rcon login timeout'))
      }, 5000)
      this._pending.set(id, {
        resolve: (body) => {
          clearTimeout(timer)
          resolve(body)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      try {
        this._sendRaw(3, this.password, id)
      } catch (err) {
        clearTimeout(timer)
        this._pending.delete(id)
        reject(err)
      }
    })
  }

  send(command) {
    if (!this._connected) return Promise.reject(new Error('rcon is not connected'))
    return new Promise((resolve, reject) => {
      const id = this._id++
      const timer = setTimeout(() => {
        this._pending.delete(id)
        reject(new Error(`rcon timeout: ${command}`))
      }, 15000)
      const pending = {
        resolve: (body) => {
          clearTimeout(timer)
          resolve(body)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      }
      this._pending.set(id, pending)
      try {
        this._sendRaw(2, command, id)
      } catch (err) {
        clearTimeout(timer)
        this._pending.delete(id)
        reject(err)
      }
    })
  }

  _rejectAll(err) {
    for (const [id, pending] of this._pending) {
      this._pending.delete(id)
      if (pending && typeof pending.reject === 'function') pending.reject(err)
    }
  }

  _onData(data) {
    this._buf = Buffer.concat([this._buf, data])
    while (this._buf.length >= 4) {
      const len = this._buf.readInt32LE(0)
      // A Source RCON packet has at least id+type+two NUL bytes.
      if (len < 10 || len > 1024 * 1024) {
        this._buf = Buffer.alloc(0)
        this._rejectAll(new Error(`invalid rcon packet length: ${len}`))
        try {
          this._sock && this._sock.destroy()
        } catch {}
        return
      }
      if (this._buf.length < 4 + len) break
      const pkt = this._buf.subarray(4, 4 + len)
      this._buf = this._buf.subarray(4 + len)
      const id = pkt.readInt32LE(0)
      const type = pkt.readInt32LE(4)
      const body = pkt.subarray(8, Math.max(8, pkt.length - 2)).toString('utf8')
      if (type === 2 && id === -1) {
        // Authentication failure has a dedicated id; reject the login call.
        this._buf = Buffer.alloc(0)
        this._rejectAll(new Error('rcon authentication failed'))
        try {
          this._sock && this._sock.end()
        } catch {}
        return
      }
      const pending = this._pending.get(id)
      if (pending) {
        this._pending.delete(id)
        if (pending && typeof pending.resolve === 'function') pending.resolve(body)
      }
    }
  }

  close() {
    this._closed = true
    const sock = this._sock
    this._sock = null
    this._connected = false
    this._rejectAll(new Error('rcon closed'))
    if (sock) {
      try {
        sock.end()
        sock.destroy()
      } catch {}
    }
  }
}

module.exports = { Rcon }
