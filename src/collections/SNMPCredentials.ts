import { type CollectionConfig, type TextField, ValidationError } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import type { SnmpCredential } from '../payload-types'

type Settings = Partial<SnmpCredential>

const community = ({ version }: Settings) => version === 'v1' || version === 'v2c'
const v3 = ({ version }: Settings) => version === 'v3'
const authentication = ({ version, securityLevel }: Settings) =>
  version === 'v3' && (securityLevel === 'authNoPriv' || securityLevel === 'authPriv')
const privacy = ({ version, securityLevel }: Settings) =>
  version === 'v3' && securityLevel === 'authPriv'

const secretFields = {
  community,
  authPassword: authentication,
  privPassword: privacy,
}

function secretField(name: keyof typeof secretFields, label: string): TextField {
  return {
    name,
    label,
    type: 'text',
    virtual: true,
    disableDuplicate: true,
    required: true,
    // Virtual fields skip Payload's default text validation.
    validate: (value, { req }) => Boolean(value) || req.t('validation:required'),
    admin: {
      readOnly: false,
      condition: secretFields[name],
      components: { Field: '@payloadcms/ui#PasswordField' },
      disabled: { bulkEdit: true, filter: true, groupBy: true },
    },
    hooks: {
      afterRead: [({ siblingData }) => siblingData.secretMasks?.[name] ?? null],
    },
  }
}

function maskSecret(value: string) {
  const characters = Array.from(value)
  return '••••••••' + (characters.length > 8 ? characters.slice(-4).join('') : '')
}

const internalOnly = { create: () => false, read: () => false, update: () => false }

export const SNMPCredentials: CollectionConfig = {
  slug: 'snmp-credentials',
  labels: { singular: 'SNMP Credential', plural: 'SNMP Credentials' },
  admin: {
    group: 'Configuration',
    hidden: ({ user }) => user?.role !== 'admin',
    useAsTitle: 'name',
  },
  access: {
    create: isAdminUser,
    read: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  versions: false,
  // Include the saved masks for projected reads without fetching the ciphertext.
  select: ({ select }) => {
    if (select && Object.keys(secretFields).some((name) => select[name] === true)) {
      return { ...select, secretMasks: true }
    }
  },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, req }) => {
        const settings = { ...originalDoc, ...data }
        if (!v3(settings)) {
          data.username = null
          data.securityLevel = null
          data.contextName = null
        }
        if (!authentication(settings)) data.authProtocol = null
        if (!privacy(settings)) data.privProtocol = null

        // Only trust stored values from the original document, never from the request.
        const encrypted = { ...originalDoc?.encryptedSecrets }
        const masks = { ...originalDoc?.secretMasks }
        for (const [name, active] of Object.entries(secretFields)) {
          if (!active(settings)) {
            delete encrypted[name]
            delete masks[name]
            data[name] = null
            continue
          }

          const input = data[name]
          if (input && input !== masks[name]) {
            if (typeof input !== 'string' || !input.trim() || /[•●]{4,}|^\*{4,}/u.test(input)) {
              throw new ValidationError({
                errors: [
                  { path: name, message: 'Enter a new secret or leave the saved value unchanged.' },
                ],
              })
            }
            if (name !== 'community' && Array.from(input).length < 8) {
              throw new ValidationError({
                errors: [{ path: name, message: 'Password must be at least 8 characters long.' }],
              })
            }
            encrypted[name] = req.payload.encrypt(input)
            masks[name] = maskSecret(input)
          }
          data[name] = encrypted[name] ? masks[name] : null
        }
        data.encryptedSecrets = encrypted
        data.secretMasks = masks
        return data
      },
    ],
  },
  fields: [
    { name: 'name', type: 'text', required: true, unique: true },
    {
      name: 'version',
      type: 'select',
      required: true,
      options: ['v1', 'v2c', 'v3'],
    },
    { name: 'description', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
    secretField('community', 'Community string'),
    { name: 'username', type: 'text', required: true, admin: { condition: v3 } },
    {
      name: 'securityLevel',
      type: 'select',
      required: true,
      options: [
        { label: 'No authentication or encryption (noAuthNoPriv)', value: 'noAuthNoPriv' },
        { label: 'Authentication without encryption (authNoPriv)', value: 'authNoPriv' },
        { label: 'Authentication and encryption (authPriv)', value: 'authPriv' },
      ],
      admin: { condition: v3 },
    },
    {
      name: 'authProtocol',
      label: 'Authentication protocol',
      type: 'select',
      required: true,
      options: ['MD5', 'SHA', 'SHA224', 'SHA256', 'SHA384', 'SHA512'],
      admin: { condition: authentication },
    },
    secretField('authPassword', 'Authentication password'),
    {
      name: 'privProtocol',
      label: 'Privacy protocol',
      type: 'select',
      required: true,
      options: ['DES', 'AES', 'AES192', 'AES256', 'AES192C', 'AES256C'],
      admin: { condition: privacy },
    },
    secretField('privPassword', 'Privacy password'),
    { name: 'contextName', type: 'text', admin: { condition: v3 } },
    { name: 'encryptedSecrets', type: 'json', hidden: true, access: internalOnly },
    { name: 'secretMasks', type: 'json', hidden: true, access: internalOnly },
  ],
}
