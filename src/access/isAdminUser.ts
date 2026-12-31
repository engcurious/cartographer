import type { Access, PayloadRequest } from 'payload'

export const isAdminUser = ({ req: { user } }: { req: PayloadRequest }) =>
  user?.collection === 'users' && user.role === 'admin'

export const isAdminOrSelf: Access = (args) => {
  if (isAdminUser(args)) return true

  const { user } = args.req
  if (user?.collection !== 'users' || user.role !== 'user') return false

  return { id: { equals: user.id } }
}
