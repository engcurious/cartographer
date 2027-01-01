// @vitest-environment node
import { EventEmitter } from 'node:events'
import { getCiphers } from 'node:crypto'
import snmp from 'net-snmp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { allowAddress } from '@/snmp/destination'
import { snmpGet, snmpWalk, type SnmpCredentials, type SnmpWalkOptions } from '@/snmp/client'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('node:dns/promises', () => ({ lookup }))

const oid = '1.3.6.1.2.1.1.3.0'
const second = '1.3.6.1.2.1.1.5.0'
const reading = { oid, type: snmp.ObjectType.TimeTicks, value: 1234 }
const options = {
  host: '192.0.2.1',
  credentials: { version: 'v2c', community: 'test-community' },
  oids: [oid],
} as const
const v3 = {
  version: 'v3',
  username: 'test-user',
  securityLevel: 'authNoPriv',
  authProtocol: 'SHA256',
  authPassword: 'test-auth-key',
} as const
const encrypted = {
  ...v3,
  securityLevel: 'authPriv',
  privProtocol: 'AES',
  privPassword: 'test-priv-key',
} as const

describe('SNMP client', () => {
  const subtree =
    vi.fn<(oid: string, count: number, feed: snmp.FeedCallback, done: snmp.DoneCallback) => void>()
  const get = vi.fn<(oids: string[], callback: snmp.GetSetCallback) => void>()
  const close = vi.fn()
  let session: EventEmitter

  beforeEach(() => {
    session = Object.assign(new EventEmitter(), { get, subtree, close })
    const mock = session as unknown as snmp.Session
    vi.spyOn(snmp, 'createSession').mockReturnValue(mock)
    vi.spyOn(snmp, 'createV3Session').mockReturnValue(mock)
    get.mockImplementation((_, done) => done(null, [reading]))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('refuses browser execution', async () => {
    vi.stubGlobal('window', {})
    await expect(snmpGet(options)).rejects.toThrow('SNMP requires a Node.js server')
    await expect(snmpWalk({ ...options, oid })).rejects.toThrow('SNMP requires a Node.js server')
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each([
    ['v1', snmp.Version1],
    ['v2c', snmp.Version2c],
  ] as const)('configures %s and closes after a single GET', async (version, expected) => {
    const credentials = { ...options.credentials, version }
    await expect(snmpGet({ ...options, credentials })).resolves.toEqual([
      { oid, type: 'TimeTicks', value: 1234 },
    ])
    expect(snmp.createSession).toHaveBeenCalledWith(options.host, credentials.community, {
      version: expected,
      port: 161,
      timeout: 3000,
      retries: 1,
      transport: 'udp4',
      reportOidMismatchErrors: true,
    })
    expect(get).toHaveBeenCalledExactlyOnceWith([oid], expect.any(Function))
    expect(close).toHaveBeenCalledOnce()
  })

  it('uses IPv6 and passes context and custom connection settings without keys', async () => {
    const host = '2001:db8::1'
    await snmpGet({
      host,
      port: 1161,
      retries: 0,
      timeout: 500,
      oids: [oid],
      credentials: {
        version: 'v3',
        username: 'reader',
        securityLevel: 'noAuthNoPriv',
        contextName: 'ctx',
      },
    })
    expect(snmp.createV3Session).toHaveBeenCalledWith(
      host,
      { name: 'reader', level: snmp.SecurityLevel.noAuthNoPriv },
      expect.objectContaining({
        transport: 'udp6',
        context: 'ctx',
        port: 1161,
        timeout: 500,
        retries: 0,
      }),
    )
  })

  it('selects the UDP family of a resolved hostname', async () => {
    lookup.mockResolvedValueOnce({ address: '2001:db8::2' })
    await snmpGet({ ...options, host: 'router.example' })
    expect(lookup).toHaveBeenCalledWith('router.example')
    expect(snmp.createSession).toHaveBeenCalledWith(
      '2001:db8::2',
      options.credentials.community,
      expect.objectContaining({ transport: 'udp6' }),
    )
  })

  it('never opens a session after the DNS deadline', async () => {
    vi.useFakeTimers()
    let finishLookup!: (result: { address: string }) => void
    lookup.mockReturnValueOnce(
      new Promise((resolve) => {
        finishLookup = resolve
      }),
    )
    const result = expect(snmpGet({ ...options, host: 'router.example' })).rejects.toThrow(
      'timed out',
    )
    await vi.runAllTimersAsync()
    await result
    finishLookup({ address: options.host })
    await Promise.resolve()
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each(['MD5', 'SHA', 'SHA224', 'SHA256', 'SHA384', 'SHA512'] as const)(
    'uses %s for authNoPriv',
    async (authProtocol) => {
      await snmpGet({ ...options, credentials: { ...v3, authProtocol } })
      expect(snmp.createV3Session).toHaveBeenCalledWith(
        options.host,
        {
          name: v3.username,
          level: snmp.SecurityLevel.authNoPriv,
          authProtocol:
            snmp.AuthProtocols[authProtocol.toLowerCase() as Lowercase<typeof authProtocol>],
          authKey: v3.authPassword,
        },
        expect.any(Object),
      )
    },
  )

  it.each([
    ['AES', snmp.PrivProtocols.aes],
    ['AES256', snmp.PrivProtocols.aes256b],
    ['AES256C', snmp.PrivProtocols.aes256r],
    ['DES', snmp.PrivProtocols.des],
  ] as const)(
    'uses the exact authPriv protocol for %s or rejects it',
    async (privProtocol, expected) => {
      const request = snmpGet({ ...options, credentials: { ...encrypted, privProtocol } })
      if (privProtocol === 'DES' && !getCiphers().includes('des-cbc')) {
        await expect(request).rejects.toThrow('privacy protocol unavailable')
        expect(snmp.createV3Session).not.toHaveBeenCalled()
        return
      }
      await request
      expect(snmp.createV3Session).toHaveBeenCalledWith(
        options.host,
        {
          name: v3.username,
          level: snmp.SecurityLevel.authPriv,
          authProtocol: snmp.AuthProtocols.sha256,
          authKey: v3.authPassword,
          privProtocol: expected,
          privKey: encrypted.privPassword,
        },
        expect.any(Object),
      )
    },
  )

  it.each([
    { ...encrypted, privProtocol: 'AES192' },
    { ...encrypted, privProtocol: 'AES192C' },
    { ...encrypted, privProtocol: 'unknown' },
    { ...v3, authProtocol: 'unknown' },
    { ...v3, authPassword: 'short' },
    { ...encrypted, privPassword: '' },
    { ...v3, securityLevel: 'noAuthNoPriv' },
    { ...encrypted, securityLevel: 'authNoPriv' },
    { ...v3, securityLevel: 'unknown' },
    { version: 'v2c', community: '' },
    { version: 'v4' },
  ])('rejects invalid credentials before opening a session (#%#)', async (credentials) => {
    await expect(
      snmpGet({ ...options, credentials: credentials as SnmpCredentials }),
    ).rejects.toThrow(/SNMP/)
    expect(snmp.createSession).not.toHaveBeenCalled()
    expect(snmp.createV3Session).not.toHaveBeenCalled()
  })

  it.each([
    { host: '' },
    { host: '999.1.1.1' },
    { host: 'udp://router' },
    { port: 0 },
    { port: 65536 },
    { timeout: -1 },
    { timeout: 30001 },
    { retries: 1.5 },
    { retries: 4 },
    { oids: [] },
    { oids: Array(33).fill(oid) },
    { oids: ['sysName.0'] },
    { oids: ['1..2'] },
    { oids: ['3.1'] },
    { oids: ['1.40.1'] },
    { oids: ['2.40.1'] },
    { oids: ['1.3.4294967296'] },
    { oids: [Array(129).fill('1').join('.')] },
  ])('rejects invalid input (#%#)', async (input) => {
    await expect(snmpGet({ ...options, ...input })).rejects.toThrow(/SNMP/)
    expect(snmp.createSession).not.toHaveBeenCalled()
  })

  it.each(['NoSuchInstance', 'NoSuchObject', 'EndOfMibView'] as const)(
    'keeps successful bindings alongside %s in a single GET',
    async (error) => {
      get.mockImplementationOnce((_, done) =>
        done(null, [reading, { oid: second, type: snmp.ObjectType[error] }]),
      )
      await expect(snmpGet({ ...options, oids: [oid, second] })).resolves.toEqual([
        { oid, type: 'TimeTicks', value: 1234 },
        { oid: second, type: error, error, value: null },
      ])
      expect(get).toHaveBeenCalledExactlyOnceWith([oid, second], expect.any(Function))
      expect(close).toHaveBeenCalledOnce()
    },
  )

  it('preserves Counter64 precision and isolates binary values from the packet', async () => {
    const packet = Buffer.concat([
      Buffer.from(options.credentials.community),
      Buffer.from([0, 255]),
    ])
    get.mockImplementationOnce((_, done) =>
      done(null, [
        { oid, type: snmp.ObjectType.Counter64, value: Buffer.from('00ffffffffffffffff', 'hex') },
        { oid: second, type: snmp.ObjectType.OctetString, value: packet.subarray(-2) },
      ]),
    )
    const results = await snmpGet({ ...options, oids: [oid, second] })
    expect(results).toEqual([
      { oid, type: 'Counter64', value: '18446744073709551615' },
      { oid: second, type: 'OctetString', value: Buffer.from([0, 255]) },
    ])
    expect((results[1].value as Buffer).buffer.byteLength).toBe(2)
  })

  it.each(
    [
      [{ ...reading, oid: second }],
      [],
      [{ oid, type: snmp.ObjectType.Counter64, value: 2 ** 60 }],
      [{ oid, type: snmp.ObjectType.Opaque, value: Buffer.alloc(32769) }],
    ].map((bindings) => ({ bindings })),
  )('closes on malformed or oversized responses (#%#)', async ({ bindings }) => {
    get.mockImplementationOnce((_, done) => done(null, bindings))
    await expect(snmpGet(options)).rejects.toThrow(/SNMP/)
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([
    [Object.assign(new Error(), { name: 'RequestTimedOutError' }), 'SNMP request timed out'],
    [new snmp.RequestFailedError('missing', snmp.ErrorStatus.NoSuchName), 'SNMP OID not found'],
    [
      new snmp.RequestFailedError('denied', snmp.ErrorStatus.AuthorizationError),
      'SNMP access denied',
    ],
    [new Error(options.credentials.community), 'SNMP network or session error'],
  ] as const)('sanitizes request failures and closes (#%#)', async (error, message) => {
    get.mockImplementationOnce((_, done) => done(error as snmp.ResponseInvalidError))
    await expect(snmpGet(options)).rejects.toThrow(new Error(message))
    expect(close).toHaveBeenCalledOnce()
  })

  it('discards sensitive authentication details and removes cached passwords', async () => {
    const cache = snmp.Authentication.authToKeyCache
    const keys = [v3.authPassword, encrypted.privPassword].map((password) =>
      snmp.Authentication.computeCacheKey(
        snmp.AuthProtocols.sha256,
        password,
        Buffer.from('engine'),
      ),
    )
    get.mockImplementationOnce((_, done) => {
      for (const key of keys) cache[key] = Buffer.alloc(32)
      done(
        new snmp.ResponseInvalidError(
          v3.authPassword,
          snmp.ResponseInvalidCode.EAuthFailure,
          encrypted,
        ),
      )
    })
    const request = snmpGet({ ...options, credentials: encrypted })
    await expect(request).rejects.toThrow(new Error('SNMP authentication or privacy check failed'))
    await expect(request).rejects.not.toHaveProperty('info')
    await expect(request).rejects.not.toHaveProperty('cause')
    for (const key of keys) expect(cache[key]).toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
  })

  it('removes both Reeder cache entries on success', async () => {
    const credentials = { ...encrypted, authProtocol: 'SHA', privProtocol: 'AES256C' } as const
    const algorithm = snmp.Encryption.algorithms[snmp.PrivProtocols.aes256r]
    const cache = snmp.Authentication.authToKeyCache
    const previous = Object.keys(cache)
    get.mockImplementationOnce((_, done) => {
      algorithm.localizationAlgorithm(
        algorithm,
        snmp.AuthProtocols.sha,
        credentials.privPassword,
        Buffer.from('engine'),
      )
      done(null, [reading])
    })
    await snmpGet({ ...options, credentials })
    expect(Object.keys(cache)).toEqual(previous)
  })

  it('sanitizes session creation errors', async () => {
    vi.mocked(snmp.createSession).mockImplementationOnce(() => {
      throw new Error(options.credentials.community)
    })
    await expect(snmpGet(options)).rejects.toThrow(new Error('SNMP network or session error'))
    expect(get).not.toHaveBeenCalled()
  })

  it.each(['error', 'close', 'throw'])('handles session %s', async (event) => {
    get.mockImplementationOnce(() => {
      const error = new Error(options.credentials.community)
      if (event === 'throw') throw error
      session.emit(event, error)
    })
    await expect(snmpGet(options)).rejects.toThrow(new Error('SNMP network or session error'))
    expect(close).toHaveBeenCalledOnce()
  })

  it('bounds a stalled session even if the library never calls back', async () => {
    vi.useFakeTimers()
    get.mockImplementationOnce(() => {})
    const result = expect(snmpGet(options)).rejects.toThrow('SNMP request timed out')
    await vi.runAllTimersAsync()
    await result
    expect(close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  describe('snmpWalk', () => {
    const root = '1.3.6.1.2.1.2.2.1.2'
    const walk = { host: options.host, credentials: options.credentials, oid: root }
    const instance = (index: number) => ({ ...reading, oid: root + '.' + index })

    it.each([
      ['v1', snmp.Version1, snmp.PduType.GetNextRequest],
      ['v2c', snmp.Version2c, snmp.PduType.GetBulkRequest],
    ] as const)(
      'runs real %s traversal against simulated UDP replies',
      async (version, protocol, pduType) => {
        const socket = Object.assign(new EventEmitter(), {
          ref: vi.fn(),
          unref: vi.fn(),
          close,
          send: vi.fn((_packet, _offset, _length, _port, _target, sent) => sent(null)),
        })
        const native = new snmp.Session(options.host, options.credentials.community, {
          version: protocol,
          dgramModule: { createSocket: () => socket },
        })
        vi.mocked(snmp.createSession).mockReturnValueOnce(native)
        const requests = vi.spyOn(native, 'registerRequest')
        const pending = snmpWalk({ ...walk, credentials: { ...walk.credentials, version } })
        expect(snmp.createSession).toHaveBeenCalledWith(
          walk.host,
          walk.credentials.community,
          expect.objectContaining({ version: protocol }),
        )
        // Use the library's own encoder and decoder, replacing only the datagram transport.
        function reply(varbinds: snmp.Varbind[], status = 0) {
          const { message } = requests.mock.calls.at(-1)![0]
          const response = message.pdu.getResponsePduForRequest()
          response.varbinds = varbinds
          response.errorStatus = status
          socket.emit('message', message.createResponseForRequest(response).toBuffer())
        }
        reply([instance(2)])
        reply([instance(10)])
        if (version === 'v1') reply([instance(10)], snmp.ErrorStatus.NoSuchName)
        else reply([{ oid: instance(10).oid, type: snmp.ObjectType.EndOfMibView, value: null }])
        expect(await pending).toEqual({
          results: [2, 10].map((i) => ({ ...instance(i), type: 'TimeTicks' })),
          truncated: false,
        })
        expect(requests.mock.calls.map(([req]) => req.message.pdu.varbinds[0].oid)).toEqual([
          root,
          instance(2).oid,
          instance(10).oid,
        ])
        for (const [req] of requests.mock.calls) {
          expect(req.message.pdu.type).toBe(pduType)
          if (version === 'v2c') expect(req.message.pdu.options.maxRepetitions).toBe(10)
        }
        expect(close).toHaveBeenCalledOnce()
      },
    )

    it('ends an empty walk at an end-of-MIB marker without returning it', async () => {
      const pending = snmpWalk(walk)
      const feed = subtree.mock.calls[0][2]
      expect(feed([{ oid: root, type: snmp.ObjectType.EndOfMibView, value: null }])).toBe(true)
      await expect(pending).resolves.toEqual({ results: [], truncated: false })
      expect(close).toHaveBeenCalledOnce()
    })

    it('preserves binary instances and Counter64 and stops at a sibling with a similar prefix', async () => {
      const packet = Buffer.concat([Buffer.from(walk.credentials.community), Buffer.from([0, 255])])
      const pending = snmpWalk(walk)
      const [base, repetitions, feed, done] = subtree.mock.calls[0]
      expect([base, repetitions]).toEqual([root, 10])
      feed([{ oid: root + '.2.7', type: snmp.ObjectType.OctetString, value: packet.subarray(-2) }])
      expect(
        feed([
          {
            oid: root + '.10.1',
            type: snmp.ObjectType.Counter64,
            value: Buffer.from('00ffffffffffffffff', 'hex'),
          },
          { ...reading, oid: root + '0.1' },
        ]),
      ).toBe(true)
      const result = await pending
      expect(feed([instance(11)])).toBe(true)
      done(new Error('late'))
      expect(result).toEqual({
        results: [
          { oid: root + '.2.7', type: 'OctetString', value: Buffer.from([0, 255]) },
          { oid: root + '.10.1', type: 'Counter64', value: '18446744073709551615' },
        ],
        truncated: false,
      })
      expect((result.results[0].value as Buffer).buffer.byteLength).toBe(2)
      expect(get).not.toHaveBeenCalled()
      expect(close).toHaveBeenCalledOnce()
    })

    it.each([
      { version: 'v3', username: 'reader', securityLevel: 'noAuthNoPriv' },
      v3,
      encrypted,
    ] as const)(
      'uses $securityLevel with an authorized resolved address and handles an empty subtree',
      async (credentials) => {
        lookup.mockResolvedValueOnce({ address: 'fd00::1' })
        const allowed = vi.fn(allowAddress)
        subtree.mockImplementationOnce((_oid, _count, _feed, done) => done(null))
        await expect(
          snmpWalk({
            ...walk,
            credentials,
            host: 'router.example',
            port: 1161,
            retries: 0,
            timeout: 500,
            allowAddress: allowed,
          }),
        ).resolves.toEqual({ results: [], truncated: false })
        expect(allowed).toHaveBeenCalledWith('fd00::1')
        expect(snmp.createV3Session).toHaveBeenCalledWith(
          'fd00::1',
          expect.objectContaining({
            level: snmp.SecurityLevel[credentials.securityLevel],
          }),
          expect.objectContaining({ transport: 'udp6', port: 1161, retries: 0, timeout: 500 }),
        )
        expect(close).toHaveBeenCalledOnce()
      },
    )

    it.each([
      { oid: 'sysName' },
      { oid: '2.40.1' },
      { oid: '1..3' },
      { oid: [root] },
      { host: ' ' },
      { port: 0 },
      { retries: 4 },
      { credentials: { ...encrypted, privProtocol: 'AES192' } },
    ])('rejects invalid WALK input (#%#)', async (input) => {
      await expect(snmpWalk({ ...walk, ...input } as SnmpWalkOptions)).rejects.toThrow(/SNMP/)
      expect(snmp.createSession).not.toHaveBeenCalled()
      expect(snmp.createV3Session).not.toHaveBeenCalled()
    })

    it('rejects an unauthorized DNS result before opening the session', async () => {
      lookup.mockResolvedValueOnce({ address: options.host })
      await expect(snmpWalk({ ...walk, host: 'router.example', allowAddress })).rejects.toThrow(
        'SNMP destination not allowed',
      )
      expect(snmp.createSession).not.toHaveBeenCalled()
    })

    it.each([root, instance(10).oid, instance(9).oid, root + '.bad'])(
      'stops invalid or non-increasing OID %s',
      async (oid) => {
        const pending = snmpWalk(walk)
        const feed = subtree.mock.calls[0][2]
        feed([instance(10)])
        expect(feed([{ ...reading, oid }])).toBe(true)
        await expect(pending).rejects.toThrow('Invalid SNMP response')
        expect(close).toHaveBeenCalledOnce()
      },
    )

    it('stops after 100 instances and cleans cached keys on early termination', async () => {
      const pending = snmpWalk({ ...walk, credentials: encrypted })
      const cache = snmp.Authentication.authToKeyCache
      const key = snmp.Authentication.computeCacheKey(
        snmp.AuthProtocols.sha256,
        v3.authPassword,
        Buffer.from('engine'),
      )
      cache[key] = Buffer.alloc(32)
      const feed = subtree.mock.calls[0][2]
      for (let i = 0; i < 10; i++) {
        const stop = feed(Array.from({ length: 10 }, (_, j) => instance(i * 10 + j + 1)))
        expect(Boolean(stop)).toBe(i === 9)
      }
      const result = await pending
      expect(result.truncated).toBe(true)
      expect(result.results).toHaveLength(100)
      expect(result.results.at(-1)?.oid).toBe(root + '.100')
      expect(cache[key]).toBeUndefined()
      expect(close).toHaveBeenCalledOnce()
    })

    it.each([16384, 16385])('bounds the combined value size across batches (%i)', async (size) => {
      const pending = snmpWalk(walk)
      const feed = subtree.mock.calls[0][2]
      feed([{ ...instance(1), type: snmp.ObjectType.OctetString, value: 'é'.repeat(8192) }])
      expect(
        feed([{ ...instance(2), type: snmp.ObjectType.Opaque, value: Buffer.alloc(size) }]),
      ).toBe(true)
      const result = await pending
      expect(result.truncated).toBe(true)
      expect(result.results).toHaveLength(size === 16384 ? 2 : 1)
      expect(close).toHaveBeenCalledOnce()
    })

    it('rejects malformed bindings without throwing from a feed callback', async () => {
      const pending = snmpWalk(walk)
      const feed = subtree.mock.calls[0][2]
      expect(
        feed([{ ...instance(1), type: snmp.ObjectType.Counter64, value: Buffer.alloc(10) }]),
      ).toBe(true)
      await expect(pending).rejects.toThrow('Invalid SNMP response')
      expect(close).toHaveBeenCalledOnce()
    })

    it('rejects partial walks on request failure without exposing secrets', async () => {
      const pending = snmpWalk({ ...walk, credentials: encrypted })
      const [, , feed, done] = subtree.mock.calls[0]
      feed([instance(1)])
      done(
        new snmp.ResponseInvalidError(
          v3.authPassword,
          snmp.ResponseInvalidCode.EAuthFailure,
          encrypted,
        ),
      )
      await expect(pending).rejects.toThrow(
        new Error('SNMP authentication or privacy check failed'),
      )
      await expect(pending).rejects.not.toHaveProperty('info')
      expect(close).toHaveBeenCalledOnce()
    })

    it('enforces one 15 second deadline across DNS and multiple batches', async () => {
      vi.useFakeTimers()
      lookup.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve({ address: '10.1.2.3' }), 5000)),
      )
      const pending = snmpWalk({ ...walk, host: 'router.example', allowAddress, timeout: 30000 })
      const rejected = expect(pending).rejects.toThrow('SNMP request timed out')
      await vi.advanceTimersByTimeAsync(5000)
      const feed = subtree.mock.calls[0][2]
      feed([instance(1)])
      await vi.advanceTimersByTimeAsync(9999)
      feed([instance(2)])
      expect(close).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await rejected
      expect(feed([instance(3)])).toBe(true)
      expect(close).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
