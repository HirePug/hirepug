import dns from 'node:dns'
import net from 'node:net'
import { createInterface } from 'node:readline'
import tls from 'node:tls'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({
  EMAIL_FROM: 'hiring@example.com',
  SMTP_HOST: 'localhost',
  SMTP_PORT: 0,
}))
vi.mock('#/server/env.ts', () => ({ getEnv: () => env }))

let server: net.Server | undefined

beforeEach(() => {
  // The driver keeps its transport, and with it the settings.
  vi.resetModules()
  env.SMTP_HOST = 'localhost'
  // Every question to a DNS server gets lost.
  vi.spyOn(dns.Resolver.prototype, 'resolve4').mockImplementation(() => {})
  vi.spyOn(dns.Resolver.prototype, 'resolve6').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  server?.close()
  server = undefined
})

/** Listens on 127.0.0.1 only, and returns the port. */
async function listen(onConnection: (socket: net.Socket) => void) {
  const listening = net.createServer((socket) => {
    socket.on('error', () => {})
    onConnection(socket)
  })
  server = listening
  await new Promise<void>((resolve) =>
    listening.listen(0, '127.0.0.1', resolve),
  )
  const address = listening.address()
  if (!address || typeof address === 'string') throw new Error('No port')
  return address.port
}

/** A mail server that keeps the lines it gets. */
async function mailServer() {
  const lines: string[] = []
  env.SMTP_PORT = await listen((socket) => {
    let inEmail = false
    socket.write('220 test\r\n')
    createInterface({ input: socket }).on('line', (line) => {
      lines.push(line)
      if (inEmail && line !== '.') return
      inEmail = line === 'DATA'
      socket.write(inEmail ? '354 go on\r\n' : '250 ok\r\n')
    })
  })
  return lines
}

async function send() {
  const { smtpDriver } = await import('./smtp.ts')
  await smtpDriver.send(
    { to: 'b@x.com', subject: 'Hi', text: 'Hi', html: 'Hi' },
    '1',
  )
}

it('reaches localhost without a DNS server, on 127.0.0.1 only', async () => {
  const lines = await mailServer()
  await import('./smtp.ts')
  const start = performance.now()
  await send()
  expect(performance.now() - start).toBeLessThan(1000)
  expect(lines).toContain('To: b@x.com')
  expect(dns.Resolver.prototype.resolve4).not.toHaveBeenCalled()
  expect(dns.Resolver.prototype.resolve6).not.toHaveBeenCalled()
})

it('tries every address of the name', async () => {
  const lines = await mailServer()
  // As a system does that gives the IPv6 address first.
  vi.spyOn(dns, 'lookup').mockImplementation(((
    _host: string,
    _options: dns.LookupAllOptions,
    callback: (error: null, addresses: dns.LookupAddress[]) => void,
  ) =>
    callback(null, [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ])) as typeof dns.lookup)
  await send()
  expect(lines).toContain('To: b@x.com')
})

it('gives a slow address longer when no other one answers', async () => {
  const lines = await mailServer()
  const { connect } = net
  const spy = vi
    .spyOn(net, 'connect')
    // The first address answers after more than half a second, the last never.
    .mockImplementation(((options: net.TcpNetConnectOpts) =>
      (options.autoSelectFamilyAttemptTimeout ?? 500) > 2000
        ? connect({ host: '127.0.0.1', port: env.SMTP_PORT })
        : connect({
            ...options,
            // An address that nobody has, and one where nobody listens.
            lookup: (_host, _options, callback) =>
              callback(null, [
                { address: '192.0.2.1', family: 4 },
                { address: '::1', family: 6 },
              ]),
          })) as typeof net.connect)
  await send()
  expect(lines).toContain('To: b@x.com')
  expect(spy).toHaveBeenCalledTimes(2)
})

it('works with an IP address', async () => {
  env.SMTP_HOST = '127.0.0.1'
  const lines = await mailServer()
  await send()
  expect(lines).toContain('To: b@x.com')
})

it.each([465, 587])(
  'gives the name of SMTP_HOST in the TLS handshake, port %i',
  async (smtpPort) => {
    const names: string[] = []
    const secure = (socket: net.Socket) => {
      const encrypted = new tls.TLSSocket(socket, {
        isServer: true,
        SNICallback: (name, callback) => {
          names.push(name)
          // The name is all this test needs, so there is no certificate.
          callback(new Error('No certificate'))
        },
      })
      encrypted.on('error', () => {})
    }
    const port = await listen((socket) => {
      if (smtpPort === 465) return secure(socket)
      socket.write('220 test\r\n')
      socket.on('data', function answer(data) {
        if (String(data).startsWith('EHLO')) {
          socket.write('250-test\r\n250 STARTTLS\r\n')
        } else {
          socket.off('data', answer)
          socket.write('220 go on\r\n')
          secure(socket)
        }
      })
    })
    // Only an administrator may listen on ports 465 and 587.
    const { connect } = net
    const spy = vi
      .spyOn(net, 'connect')
      .mockImplementation(() => connect({ host: 'localhost', port }))
    env.SMTP_PORT = smtpPort
    await expect(send()).rejects.toThrow()
    expect(spy).toHaveBeenCalledWith({ host: 'localhost', port: smtpPort })
    expect(names).toEqual(['localhost'])
  },
)

it('fails with a code for an unknown host', async () => {
  // Longer than a name can be, so no DNS server is asked and none can be slow.
  env.SMTP_HOST = `${'x'.repeat(64)}.invalid`
  await expect(send()).rejects.toMatchObject({ code: expect.any(String) })
})

it('fails with a code when the mail server is down', async () => {
  await mailServer()
  await new Promise((resolve) => server?.close(resolve))
  await expect(send()).rejects.toMatchObject({ code: 'ECONNREFUSED' })
})
