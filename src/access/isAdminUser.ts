import type { Access } from 'payload'

export const isAdminUser: Access = ({ req: { payload, user } }) =>
  !!user && user.collection === payload.config.admin.user
