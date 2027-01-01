// @vitest-environment node
import { EventEmitter } from 'node:events'
import { getCiphers } from 'node:crypto'
import snmp from 'net-snmp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { snmpGet, type SnmpCredentials } from '@/snmp/client'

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

describe('snmpGet', () => {
  const get = vi.fn<(oids: string[], callback: snmp.GetSetCallback) => void>()
  const close = vi.fn()
  let session: EventEmitter

  beforeEach(() => {
    session = Object.assign(new EventEmitter(), { get, close })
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
})
