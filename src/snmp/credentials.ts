import { APIError, Forbidden, type PayloadRequest } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import type { Device, SnmpCredential } from '../payload-types'
import type { SnmpCredentials } from './client'

function readFailed(): never {
  throw new APIError('Unable to retrieve device SNMP credentials')
}

function decryptSecret(
  req: PayloadRequest,
  secrets: SnmpCredential['encryptedSecrets'],
  field: 'community' | 'authPassword' | 'privPassword',
): string {
  const ciphertext =
    secrets && typeof secrets === 'object' && !Array.isArray(secrets) ? secrets[field] : null
  if (typeof ciphertext !== 'string' || !ciphertext.trim()) {
    throw new APIError('Missing encrypted SNMP secret')
  }

  let value: string
  try {
    value = req.payload.decrypt(ciphertext)
  } catch {
    throw new APIError('Unable to decrypt SNMP secret')
  }
  if (typeof value !== 'string' || !value.trim() || /[•●]{4,}|^\*{4,}/u.test(value)) {
    throw new APIError('Invalid SNMP secret')
  }
  return value
}

/** For server-side SNMP operations only. Never serialize or log the returned credentials. */
export function getDeviceSNMPCredentials(
  req: PayloadRequest,
  deviceId: Device['id'],
): Promise<SnmpCredentials>
export function getDeviceSNMPCredentials(
  req: PayloadRequest,
  deviceId: Device['id'],
  options: { includeHost: true },
): Promise<{ host: string; credentials: SnmpCredentials }>
export async function getDeviceSNMPCredentials(
  req: PayloadRequest,
  deviceId: Device['id'],
  options?: { includeHost: true },
) {
  if (typeof window !== 'undefined' || !isAdminUser({ req })) throw new Forbidden()

  const device = await req.payload
    .findByID({
      collection: 'devices',
      id: deviceId,
      req,
      overrideAccess: false,
      depth: 0,
      disableErrors: true,
      select: { host: true, snmpCredential: true },
    })
    .catch(readFailed)
  if (!device) throw new APIError('Device not found', 404)
  const assigned = device.snmpCredential
  if (!assigned) throw new APIError('No SNMP credentials assigned to this device', 400)

  // Keep the host and profile assignment from the same device revision.
  const credentials = await readAssignedProfile(
    req,
    typeof assigned === 'string' ? assigned : assigned.id,
  )
  return options?.includeHost ? { host: device.host, credentials } : credentials
}

async function readAssignedProfile(req: PayloadRequest, id: string): Promise<SnmpCredentials> {
  // Only this read needs access to the hidden, field-protected ciphertext.
  const profile = await req.payload
    .findByID({
      collection: 'snmp-credentials',
      id,
      req,
      overrideAccess: true,
      showHiddenFields: true,
      depth: 0,
      disableErrors: true,
      select: {
        version: true,
        username: true,
        securityLevel: true,
        contextName: true,
        authProtocol: true,
        privProtocol: true,
        encryptedSecrets: true,
      },
    })
    .catch(readFailed)
  if (!profile) throw new APIError('Assigned SNMP credential profile not found', 404)

  const { version, encryptedSecrets, username, securityLevel, contextName } = profile
  if (version === 'v1' || version === 'v2c') {
    return { version, community: decryptSecret(req, encryptedSecrets, 'community') }
  }
  if (version !== 'v3') throw new APIError('Invalid SNMP credential version')
  if (typeof username !== 'string' || !username.trim() || !securityLevel) {
    throw new APIError('Missing SNMPv3 username or security level')
  }
  if (contextName != null && typeof contextName !== 'string') {
    throw new APIError('Invalid SNMPv3 context name')
  }

  const identity = { username, ...(contextName && { contextName }) }
  if (securityLevel === 'noAuthNoPriv') return { version, securityLevel, ...identity }
  if (securityLevel !== 'authNoPriv' && securityLevel !== 'authPriv') {
    throw new APIError('Invalid SNMPv3 security level')
  }
  const { authProtocol, privProtocol } = profile
  if (typeof authProtocol !== 'string' || !authProtocol.trim()) {
    throw new APIError('Missing SNMPv3 authentication protocol')
  }
  if (securityLevel === 'authNoPriv') {
    return {
      version,
      securityLevel,
      ...identity,
      authProtocol,
      authPassword: decryptSecret(req, encryptedSecrets, 'authPassword'),
    }
  }
  if (typeof privProtocol !== 'string' || !privProtocol.trim()) {
    throw new APIError('Missing SNMPv3 privacy protocol')
  }
  return {
    version,
    securityLevel,
    ...identity,
    authProtocol,
    authPassword: decryptSecret(req, encryptedSecrets, 'authPassword'),
    privProtocol,
    privPassword: decryptSecret(req, encryptedSecrets, 'privPassword'),
  }
}
