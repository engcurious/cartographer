import type { CollectionConfig } from 'payload'
import { text } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'

export const MonitoringProfiles: CollectionConfig = {
  slug: 'monitoring-profiles',
  labels: { singular: 'Monitoring Profile', plural: 'Monitoring Profiles' },
  admin: {
    group: 'Configuration',
    hidden: ({ user }) => user?.role !== 'admin',
    useAsTitle: 'name',
    defaultColumns: ['name', 'description', 'createdBy', 'updatedAt'],
    listSearchableFields: ['name', 'description'],
  },
  access: {
    create: isAdminUser,
    read: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  versions: false,
  fields: [
    {
      name: 'name',
      type: 'text',
      hasMany: false,
      required: true,
      unique: true,
      validate: (value, options) =>
        typeof value === 'string' && value.trim()
          ? text(value, options)
          : options.req.t('validation:required'),
    },
    { name: 'description', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
  ],
}
