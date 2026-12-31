import type { CollectionConfig } from 'payload'

import { isAdminOrSelf, isAdminUser } from '../access/isAdminUser'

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
    useAsTitle: 'email',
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
    ],
  },
  fields: [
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
