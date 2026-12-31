import type { CollectionConfig } from 'payload'

import { isAdminUser } from '../access/isAdminUser'
import { testSNMPEndpoint } from '../snmp/connectivity'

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
  },
  endpoints: [testSNMPEndpoint],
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
      name: 'monitoringEnabled',
      label: 'Monitoring enabled',
      type: 'checkbox',
      defaultValue: false,
    },
  ],
  versions: true,
}
