import { APIError, type CollectionConfig, type TextField } from 'payload'
import { text } from 'payload/shared'

import { isAdminUser } from '../access/isAdminUser'
import { appendMeasurement } from '../mib/appendMeasurement'
import {
  isNumericMetric,
  metricNamePattern,
  metricTypeOptions,
  operationOptions,
} from '../mib/measurement'
import { validNumericOid } from '../snmp/oids'
import { testProfileEndpoint } from '../snmp/testProfile'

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
    components: {
      edit: { beforeDocumentControls: ['/components/TestProfileButton#TestProfileButton'] },
    },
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
  endpoints: [appendMeasurement, testProfileEndpoint],
  hooks: {
    beforeDelete: [
      async ({ id, req }) => {
        const { docs } = await req.payload.find({
          collection: 'devices',
          overrideAccess: true,
          req,
          where: { monitoringProfiles: { equals: id } },
          limit: 1,
          pagination: false,
          depth: 0,
          select: {}, // Only the device ID is needed.
        })
        if (docs.length) {
          throw new APIError(
            'This monitoring profile is assigned to one or more devices. Remove all device assignments before deleting it.',
            409,
          )
        }
      },
    ],
  },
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
      hooks: {
        beforeChange: [
          ({ value }) => {
            if (!Array.isArray(value)) return value
            // Hidden fields can still be submitted when a measurement changes type.
            for (const row of value) {
              if (!row || typeof row !== 'object') continue
              if (row.metricType !== 'gauge') row.offset = 0
              if (!isNumericMetric(row.metricType)) {
                row.multiplier = 1
                row.unit = null
              }
            }
            return value
          },
        ],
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
        {
          type: 'row',
          admin: { condition: (_, { metricType }) => isNumericMetric(metricType) },
          fields: [
            {
              name: 'multiplier',
              type: 'number',
              hasMany: false,
              defaultValue: 1,
              validate: (value, { siblingData }) => {
                if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) {
                  return 'Enter a finite, non-zero multiplier.'
                }
                if (
                  value < 0 &&
                  'metricType' in siblingData &&
                  siblingData.metricType === 'counter'
                ) {
                  return 'Counter multipliers must be positive.'
                }
                return true
              },
            },
            {
              name: 'offset',
              type: 'number',
              hasMany: false,
              defaultValue: 0,
              admin: { condition: (_, { metricType }) => metricType === 'gauge' },
              validate: (value) => Number.isFinite(value) || 'Enter a finite offset.',
            },
            { name: 'unit', type: 'text' },
          ],
        },
        { name: 'description', type: 'textarea' },
        { name: 'enabled', type: 'checkbox', defaultValue: true },
        { name: 'mibMetadata', type: 'json', admin: { hidden: true } },
      ],
    },
    {
      name: 'assignedDevices',
      label: 'Assigned Devices',
      type: 'join',
      collection: 'devices',
      on: 'monitoringProfiles',
      maxDepth: 0,
      defaultSort: 'name',
      admin: {
        allowCreate: false,
        condition: (_, __, { operation }) => operation === 'update',
        defaultColumns: ['name', 'host', 'monitoringEnabled'],
      },
    },
    { name: 'notes', type: 'textarea' },
  ],
}
