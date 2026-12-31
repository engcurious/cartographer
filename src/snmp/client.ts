import { getCiphers, getHashes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import snmp from 'net-snmp'

const authProtocols = {
  MD5: snmp.AuthProtocols.md5,
  SHA: snmp.AuthProtocols.sha,
  SHA224: snmp.AuthProtocols.sha224,
  SHA256: snmp.AuthProtocols.sha256,
  SHA384: snmp.AuthProtocols.sha384,
  SHA512: snmp.AuthProtocols.sha512,
}

const privProtocols = {
  DES: snmp.PrivProtocols.des,
  AES: snmp.PrivProtocols.aes,
  AES256: snmp.PrivProtocols.aes256b, // Blumenthal
  AES256C: snmp.PrivProtocols.aes256r, // Reeder (Cisco)
} as const

type Auth = { authProtocol: keyof typeof authProtocols; authPassword: string }
type Privacy = {
  privProtocol: keyof typeof privProtocols | 'AES192' | 'AES192C'
  privPassword: string
}

type V3Credentials = {
  version: 'v3'
  username: string
  contextName?: string
} & (
  | { securityLevel: 'noAuthNoPriv' }
  | ({ securityLevel: 'authNoPriv' } & Auth)
  | ({ securityLevel: 'authPriv' } & Auth & Privacy)
)

export type SnmpCredentials = { version: 'v1' | 'v2c'; community: string } | V3Credentials

export type SnmpGetOptions = {
  host: string
  credentials: SnmpCredentials
  oids: readonly string[]
  /** Check the exact resolved IP before opening a session. */
  allowAddress?: (address: string) => boolean
  port?: number
  timeout?: number
  retries?: number
}

export type SnmpResult = {
  oid: string
  type: string
  value: string | number | boolean | Buffer | null
  error?: string
}

function validText(value: unknown, maxBytes: number, minLength = 1): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value) <= maxBytes &&
    !!value.trim() &&
    Array.from(value).length >= minLength
  )
}

function v3User(credentials: V3Credentials & Partial<Auth & Privacy>): snmp.User {
  const { username, contextName, securityLevel } = credentials
  const { authProtocol, authPassword, privProtocol, privPassword } = credentials
  if (
    !validText(username, 32) ||
    (contextName != null &&
      (typeof contextName !== 'string' || Buffer.byteLength(contextName) > 32))
  ) {
    throw new Error('Invalid SNMPv3 username or context name')
  }
  if (!['noAuthNoPriv', 'authNoPriv', 'authPriv'].includes(securityLevel)) {
    throw new Error('Unsupported SNMPv3 security level')
  }
  if (
    (securityLevel === 'noAuthNoPriv' && (authProtocol != null || authPassword != null)) ||
    (securityLevel !== 'authPriv' && (privProtocol != null || privPassword != null))
  ) {
    throw new Error('SNMPv3 credentials conflict with the security level')
  }

  const user: snmp.User = { name: username, level: snmp.SecurityLevel[securityLevel] }
  if (securityLevel === 'noAuthNoPriv') return user

  if (
    typeof authProtocol !== 'string' ||
    !Object.hasOwn(authProtocols, authProtocol) ||
    !getHashes().includes(authProtocol === 'SHA' ? 'sha1' : authProtocol.toLowerCase())
  ) {
    throw new Error('Unsupported SNMPv3 authentication protocol')
  }
  if (!validText(authPassword, 1024, 8)) throw new Error('Invalid SNMPv3 authentication password')
  user.authProtocol = authProtocols[authProtocol]
  user.authKey = authPassword
  if (securityLevel === 'authNoPriv') return user

  if (
    typeof privProtocol !== 'string' ||
    privProtocol === 'AES192' ||
    privProtocol === 'AES192C' ||
    !Object.hasOwn(privProtocols, privProtocol)
  ) {
    throw new Error('Unsupported SNMPv3 privacy protocol')
  }
  const protocol = privProtocols[privProtocol]
  if (!getCiphers().includes(snmp.Encryption.algorithms[protocol].CRYPTO_ALGORITHM)) {
    throw new Error('SNMPv3 privacy protocol unavailable in this Node.js runtime')
  }
  if (!validText(privPassword, 1024, 8)) throw new Error('Invalid SNMPv3 privacy password')
  user.privProtocol = protocol
  user.privKey = privPassword
  return user
}

function clearCachedKeys(user: snmp.User) {
  if (!user.authKey) return
  // net-snmp 3.x keys its process-wide cache by protocol + plaintext password + engine ID.
  const cache = snmp.Authentication.authToKeyCache
  const protocol = String(user.authProtocol)
  const authPrefix = protocol + user.authKey
  const privPrefix = user.privKey && protocol + user.privKey
  for (const key of Object.keys(cache)) {
    if (privPrefix && key.startsWith(privPrefix)) {
      // Reeder can cache a second round using the first round's key as its input.
      if (user.privProtocol === snmp.PrivProtocols.aes256r && cache[key]?.length < 32) {
        delete cache[protocol + cache[key] + key.slice(privPrefix.length)]
      }
      delete cache[key]
    } else if (key.startsWith(authPrefix)) {
      delete cache[key]
    }
  }
}

function validHost(host: string) {
  if (typeof host !== 'string' || host.length > 253) return false
  if (isIP(host)) return true
  if (/^[\d.]+$/.test(host)) return false
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
  return host
    .replace(/\.$/, '')
    .split('.')
    .every((part) => label.test(part))
}

export function validOid(oid: string) {
  if (typeof oid !== 'string' || oid.length > 1407) return false
  const arcs = oid.split('.')
  // The installed BER codec only round-trips second arcs below 40, even under root 2.
  return (
    arcs.length >= 2 &&
    arcs.length <= 128 &&
    Number(arcs[0]) <= 2 &&
    Number(arcs[1]) < 40 &&
    arcs.every((arc) => /^(0|[1-9]\d{0,9})$/.test(arc) && Number(arc) <= 0xffffffff)
  )
}

function requestError(error: unknown) {
  if (
    error instanceof Error &&
    (error.name === 'RequestTimedOutError' || ('code' in error && error.code === 'ETIMEDOUT'))
  ) {
    return new Error('SNMP request timed out')
  }
  if (error instanceof snmp.ResponseInvalidError) {
    const { EAuthFailure, ECommunityNoMatch, ECouldNotDecrypt } = snmp.ResponseInvalidCode
    if ([EAuthFailure, ECommunityNoMatch, ECouldNotDecrypt].includes(error.code)) {
      return new Error('SNMP authentication or privacy check failed')
    }
    return new Error('Invalid SNMP response')
  }
  if (error instanceof snmp.RequestFailedError) {
    if (error.status === snmp.ErrorStatus.NoSuchName) return new Error('SNMP OID not found')
    if (error.status === snmp.ErrorStatus.TooBig) return new Error('SNMP response too large')
    if ([snmp.ErrorStatus.NoAccess, snmp.ErrorStatus.AuthorizationError].includes(error.status)) {
      return new Error('SNMP access denied')
    }
  }
  return new Error('SNMP network or session error')
}

function readResults(bindings: snmp.Varbind[], oids: readonly string[]): SnmpResult[] {
  if (bindings.length !== oids.length) throw new Error('Invalid SNMP response')
  let bytes = 0
  return bindings.map((binding, index) => {
    const { oid, type, value } = binding
    if (oid !== oids[index] || typeof type !== 'number' || !snmp.ObjectType[type]) {
      throw new Error('Invalid SNMP response')
    }
    const name = snmp.ObjectType[type]
    if (snmp.isVarbindError(binding)) return { oid, type: name, value: null, error: name }

    bytes += typeof value === 'string' || Buffer.isBuffer(value) ? Buffer.byteLength(value) : 8
    if (bytes > 32768) throw new Error('SNMP response too large')
    if (type === snmp.ObjectType.Counter64) {
      // BER may include a leading zero to keep the unsigned value positive.
      if (
        !Buffer.isBuffer(value) ||
        !value.length ||
        value.length > 9 ||
        (value.length === 9 && value[0] !== 0)
      ) {
        throw new Error('Invalid SNMP Counter64')
      }
      return { oid, type: name, value: BigInt('0x' + value.toString('hex')).toString() }
    }
    if (Buffer.isBuffer(value)) {
      // A view of the UDP packet could expose the community through its backing store.
      const copy = Buffer.alloc(value.length)
      value.copy(copy)
      return { oid, type: name, value: copy }
    }
    if (
      value !== null &&
      typeof value !== 'number' &&
      typeof value !== 'boolean' &&
      typeof value !== 'string'
    ) {
      throw new Error('Invalid SNMP value')
    }
    return { oid, type: name, value }
  })
}

/** Node.js only. The caller must authorize the managed device before supplying its host. */
export async function snmpGet({
  host,
  credentials,
  oids,
  allowAddress,
  port = 161,
  timeout = 3000,
  retries = 1,
}: SnmpGetOptions): Promise<SnmpResult[]> {
  if (typeof window !== 'undefined') throw new Error('SNMP requires a Node.js server')
  if (!validHost(host)) throw new Error('Invalid SNMP host')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SNMP port')
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 30000) {
    throw new Error('Invalid SNMP timeout')
  }
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) {
    throw new Error('Invalid SNMP retries')
  }
  const requested = Array.isArray(oids) && oids.length <= 32 ? [...oids] : []
  if (!requested.length || !requested.every(validOid)) {
    throw new Error('Expected 1 to 32 numeric SNMP OIDs')
  }
  if (!credentials || !['v1', 'v2c', 'v3'].includes(credentials.version)) {
    throw new Error('Unsupported SNMP version')
  }
  if (credentials.version !== 'v3' && !validText(credentials.community, 255)) {
    throw new Error('Invalid SNMP community')
  }
  const { version } = credentials
  const auth = version === 'v3' ? v3User(credentials) : credentials.community
  const context = version === 'v3' ? credentials.contextName : undefined

  // Bound DNS and stalled sessions too. v3 can require discovery and clock synchronization.
  const maxWait = timeout * (retries + 1) * (version === 'v3' ? 3 : 1) + 1000
  const timedOut = new Error('SNMP request timed out')
  const denied = new Error('SNMP destination not allowed')
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timedOut), maxWait)
  })
  let session: snmp.Session | undefined
  let bindings: snmp.Varbind[]
  try {
    const address = isIP(host) ? host : (await Promise.race([lookup(host), deadline])).address
    if (allowAddress && !allowAddress(address)) throw denied
    const options = {
      port,
      timeout,
      retries,
      transport: isIP(address) === 6 ? 'udp6' : 'udp4',
      reportOidMismatchErrors: true,
    } as const
    const request = new Promise<snmp.Varbind[]>((resolve, reject) => {
      session =
        typeof auth === 'string'
          ? snmp.createSession(address, auth, {
              ...options,
              version: version === 'v1' ? snmp.Version1 : snmp.Version2c,
            })
          : snmp.createV3Session(address, auth, { ...options, context })
      session.on('error', reject)
      session.on('close', () => reject(new Error()))
      session.get(requested, (error, bindings) => {
        if (error || !bindings) reject(error)
        else resolve(bindings)
      })
    })
    bindings = await Promise.race([request, deadline])
  } catch (error) {
    if (error === timedOut || error === denied) throw error
    throw requestError(error)
  } finally {
    clearTimeout(timer)
    try {
      session?.close()
    } catch {
      // The socket may already have closed.
    }
    if (typeof auth !== 'string') clearCachedKeys(auth)
  }
  return readResults(bindings, requested)
}
