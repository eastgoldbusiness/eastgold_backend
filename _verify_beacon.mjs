// Verify a text/plain beacon (what the browser now sends) is parsed + stored,
// and that a cross-origin request WITHOUT CORS whitelisting still reaches the
// controller (simple request → no preflight → server receives it).
import http from 'node:http'
import { app } from './index.js'
import { ClickEvent } from './models/ClickEvent.js'

const created = []
ClickEvent.create = async (d) => { created.push(d); return { _id: 'x', ...d } }

const server = app.listen(0)
await new Promise((r) => server.once('listening', r))
const base = `http://127.0.0.1:${server.address().port}`

function post(path, { origin, contentType, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': contentType }
    if (origin) headers.Origin = origin
    headers['Content-Length'] = Buffer.byteLength(body)
    const r = http.request(base + path, { method: 'POST', headers }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => resolve({ status: res.statusCode, body: buf }))
    })
    r.on('error', reject)
    r.write(body)
    r.end()
  })
}

let pass = 0, fail = 0
const check = (n, c, x = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + ' ' + x)) }

// text/plain beacon from a NON-whitelisted (production-like) origin
const r1 = await post('/api/analytics/click', {
  origin: 'https://eastgold.example.com',
  contentType: 'text/plain;charset=UTF-8', // exactly what sendBeacon(Blob 'text/plain') sends
  body: JSON.stringify({ type: 'whatsapp' }),
})
check('text/plain beacon parsed + stored (201)', r1.status === 201 && created.length === 1 && created[0].type === 'whatsapp', JSON.stringify(r1) + ' created=' + JSON.stringify(created))

// invalid type still rejected
const r2 = await post('/api/analytics/click', { contentType: 'text/plain', body: JSON.stringify({ type: 'junk' }) })
check('invalid type still rejected (400)', r2.status === 400, JSON.stringify(r2))

// malformed body → should not crash the process
const r3 = await post('/api/analytics/click', { contentType: 'text/plain', body: 'not-json' })
check('malformed body handled (400/500, no crash)', r3.status >= 400, JSON.stringify(r3))

server.close()
console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
