import { APIError, type CollectionConfig, type PayloadRequest } from 'payload'

import { isAdminOrSelf, isAdminUser } from '../access/isAdminUser'

async function requireAnotherAdmin(req: PayloadRequest, id: string | number, message: string) {
  const { totalDocs } = await req.payload.count({
    collection: 'users',
    overrideAccess: true,
    req,
    where: { role: { equals: 'admin' }, id: { not_equals: id } },
  })
  if (totalDocs === 0) throw new APIError(message, 409)
}

export const Users: CollectionConfig = {
  slug: 'users',
  access: {
    create: isAdminUser,
    read: isAdminOrSelf,
    update: isAdminOrSelf,
    delete: isAdminUser,
  },
  admin: {
    hidden: ({ user }) => user?.role !== 'admin',
    useAsTitle: 'fullName',
  },
  auth: true,
  hooks: {
    beforeChange: [
      async ({ data, operation, req }) => {
        if (operation !== 'create') return data

        const { totalDocs } = await req.payload.count({
          collection: 'users',
          overrideAccess: true,
          req,
        })
        if (totalDocs === 0) data.role = 'admin'
        return data
      },
      async ({ data, operation, originalDoc, req }) => {
        const demoting = data.role !== undefined && data.role !== 'admin'
        if (operation === 'update' && originalDoc?.role === 'admin' && demoting) {
          await requireAnotherAdmin(
            req,
            originalDoc.id,
            'Cannot change the role of the last administrator.',
          )
        }
        return data
      },
    ],
    beforeDelete: [
      ({ id, req }) => requireAnotherAdmin(req, id, 'Cannot delete the last administrator.'),
    ],
  },
  fields: [
    {
      name: 'fullName',
      label: 'Full name',
      type: 'text',
      required: true,
    },
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'user',
      access: {
        update: isAdminUser,
      },
      admin: {
        condition: (_data, _siblingData, { user }) => Boolean(user),
      },
      options: [
        { label: 'Admin', value: 'admin' },
        { label: 'User', value: 'user' },
      ],
    },
  ],
  versions: false,
}
