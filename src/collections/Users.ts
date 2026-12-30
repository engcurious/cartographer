import type { CollectionConfig } from 'payload'

import { isAdminUser } from '../access/isAdminUser'

export const Users: CollectionConfig = {
  slug: 'users',
  access: {
    create: isAdminUser,
    read: isAdminUser,
    update: isAdminUser,
    delete: isAdminUser,
  },
  admin: {
    useAsTitle: 'email',
  },
  auth: true,
  fields: [
    // Email added by default
    // Add more fields as needed
  ],
  versions: false,
}
