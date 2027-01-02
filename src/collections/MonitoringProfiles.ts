import type { CollectionConfig, TextField } from 'payload'
import { text } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'
import { appendMeasurement } from '../mib/appendMeasurement'
import { metricNamePattern, metricTypeOptions, operationOptions } from '../mib/measurement'
import { validNumericOid } from '../snmp/oids'

const nameField: TextField = {
  name: 'name',
  type: 'text',
  hasMany: false,
  required: true,
  validate: (value, options) =>
    typeof value === 'string' && value.trim()
      ? text(value, options)
      : options.req.t('validation:required'),
}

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
  endpoints: [appendMeasurement],
  fields: [
    { ...nameField, unique: true },
    { name: 'description', type: 'textarea' },
    {
      name: 'measurements',
      type: 'array',
      labels: { singular: 'Measurement', plural: 'Measurements' },
      admin: {
        components: {
          RowLabel: '/components/MeasurementRowLabel#MeasurementRowLabel',
          afterInput: ['/components/AddFromMIB#AddFromMIB'],
        },
      },
      validate: (rows) => {
        if (!Array.isArray(rows)) return true
        const names = new Set<string>()
        for (const row of rows) {
          const metric = (row as { metricName?: string })?.metricName
          if (!metric) continue
          if (names.has(metric)) return `Metric name "${metric}" is already used in this profile.`
          names.add(metric)
        }
        return true
      },
      fields: [
        {
          type: 'row',
          fields: [
            nameField,
            {
              name: 'metricName',
              type: 'text',
              hasMany: false,
              required: true,
              validate: (value, options) =>
                typeof value === 'string' && metricNamePattern.test(value)
                  ? text(value, options)
                  : 'Start with a letter or underscore and use only ASCII letters, digits and underscores.',
            },
          ],
        },
        {
          name: 'oid',
          label: 'OID',
          type: 'text',
          hasMany: false,
          required: true,
          admin: {
            description:
              'For GET, include the scalar .0 or the instance index. For WALK, enter the table column OID.',
          },
          validate: (value) =>
            (typeof value === 'string' && validNumericOid(value, 'mib')) ||
            'Enter a numeric OID such as 1.3.6.1.2.1.1.3.0.',
        },
        {
          type: 'row',
          fields: [
            {
              name: 'operation',
              type: 'select',
              required: true,
              defaultValue: 'get',
              options: operationOptions,
            },
            {
              name: 'metricType',
              label: 'Metric Type',
              type: 'select',
              required: true,
              defaultValue: 'gauge',
              options: metricTypeOptions,
            },
          ],
        },
        { name: 'description', type: 'textarea' },
        { name: 'enabled', type: 'checkbox', defaultValue: true },
        { name: 'mibMetadata', type: 'json', admin: { hidden: true } },
      ],
    },
    { name: 'notes', type: 'textarea' },
  ],
}
