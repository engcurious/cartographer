import type { CollectionConfig } from 'payload'
import { extractID, relationship } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'
import { testSNMPEndpoint } from '../snmp/connectivity'
import { queryOIDEndpoint } from '../snmp/query'
import {
  isSystemInfoSave,
  refreshSystemInfoEndpoint,
  saveDeviceSystemInfo,
} from '../snmp/saveSystemInfo'

export const Devices: CollectionConfig = {
  slug: 'devices',
  labels: {
    singular: 'Device',
    plural: 'Devices',
  },
  access: {
    create: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  admin: {
    components: {
      edit: { beforeDocumentControls: ['/components/TestSNMPButton#TestSNMPButton'] },
    },
    group: 'Resources',
    useAsTitle: 'name',
    defaultColumns: [
      'name',
      'host',
      'macAddress',
      'vendor',
      'monitoringProfiles',
      'monitoringEnabled',
    ],
  },
  endpoints: [testSNMPEndpoint, refreshSystemInfoEndpoint, queryOIDEndpoint],
  hooks: {
    beforeChange: [
      ({ data, operation, originalDoc }) => {
        if (operation === 'update' && data.host !== undefined && data.host !== originalDoc.host) {
          data.systemInfo = {
            sysName: null,
            sysDescr: null,
            sysObjectID: null,
            sysUpTime: null,
            sysContact: null,
            sysLocation: null,
            retrievedAt: null,
          }
        }
        return data
      },
    ],
    afterChange: [
      async ({ data, doc, operation, previousDoc, req }) => {
        if (isSystemInfoSave(req) || !isAdminUser({ req })) return doc

        // The response document can omit the relationship (GraphQL or a field selection).
        if (!data.snmpCredential) return doc
        if (
          operation === 'update' &&
          data.host === previousDoc.host &&
          previousDoc.snmpCredential &&
          extractID(data.snmpCredential) === extractID(previousDoc.snmpCredential)
        ) {
          return doc
        }

        const result = await saveDeviceSystemInfo(req, doc.id)
        if (result.success) {
          // Refresh the save response without expanding the caller's field selection.
          if (doc.systemInfo) {
            for (const [key, value] of Object.entries(result.systemInfo)) {
              if (key in doc.systemInfo) doc.systemInfo[key] = value
            }
          }
          if ('updatedAt' in doc) doc.updatedAt = result.updatedAt
        }
        return doc
      },
    ],
  },
  fields: [
    {
      name: 'name',
      label: 'Name',
      type: 'text',
      required: true,
    },
    {
      name: 'host',
      label: 'Host',
      type: 'text',
      required: true,
      admin: {
        description: 'IP address or hostname',
      },
    },
    {
      name: 'macAddress',
      label: 'MAC address',
      type: 'text',
    },
    {
      name: 'vendor',
      label: 'Vendor',
      type: 'text',
    },
    {
      name: 'model',
      label: 'Model',
      type: 'text',
    },
    {
      name: 'description',
      label: 'Description',
      type: 'textarea',
    },
    {
      name: 'notes',
      label: 'Notes',
      type: 'textarea',
    },
    {
      name: 'snmpCredential',
      label: 'SNMP Credentials',
      type: 'relationship',
      relationTo: 'snmp-credentials',
      hasMany: false,
      required: false,
      maxDepth: 0,
      access: {
        create: isAdminUser,
        // GraphQL resolves relationships independently of maxDepth.
        read: (args) => isAdminUser(args) && args.req.payloadAPI !== 'GraphQL',
        update: isAdminUser,
      },
    },
    {
      name: 'monitoringProfiles',
      label: 'Monitoring Profiles',
      type: 'relationship',
      relationTo: 'monitoring-profiles',
      hasMany: true,
      required: false,
      maxDepth: 0,
      access: {
        create: isAdminUser,
        read: isAdminUser,
        update: isAdminUser,
      },
      admin: { allowCreate: false, allowEdit: false },
      validate: (value, options) => {
        if (Array.isArray(value) && new Set<unknown>(value).size !== value.length) {
          return 'Select each monitoring profile only once.'
        }
        return relationship(value, options)
      },
    },
    {
      name: 'monitoringEnabled',
      label: 'Monitoring enabled',
      type: 'checkbox',
      defaultValue: false,
    },
    {
      name: 'systemInfo',
      label: 'SNMP System Information',
      type: 'group',
      admin: {
        readOnly: true,
        components: { Label: '/components/SystemInfoLabel#SystemInfoLabel' },
      },
      access: {
        create: () => false,
        update: ({ req }) => isSystemInfoSave(req),
      },
      fields: [
        { name: 'sysName', label: 'System name', type: 'text', admin: { readOnly: true } },
        {
          name: 'sysDescr',
          label: 'System description',
          type: 'textarea',
          admin: { readOnly: true },
        },
        { name: 'sysObjectID', label: 'System object ID', type: 'text', admin: { readOnly: true } },
        { name: 'sysUpTime', label: 'System uptime', type: 'number', admin: { readOnly: true } },
        { name: 'sysContact', label: 'System contact', type: 'text', admin: { readOnly: true } },
        { name: 'sysLocation', label: 'System location', type: 'text', admin: { readOnly: true } },
        {
          name: 'retrievedAt',
          label: 'Last retrieved',
          type: 'date',
          admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
        },
      ],
    },
  ],
  versions: true,
}
