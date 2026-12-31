'use client'

import { FieldLabel, useDocumentInfo, useForm } from '@payloadcms/ui'
import type { GroupFieldLabelClientProps } from 'payload'

import { SNMPButton } from './TestSNMPButton'

export function SystemInfoLabel({ field, path }: GroupFieldLabelClientProps) {
  const { data, setData, setLastUpdateTime, incrementVersionCount } = useDocumentInfo()
  const { dispatchFields } = useForm()

  return (
    <>
      <h3 className="group-field__title field-label--with-control">
        <FieldLabel as="span" label={field?.label} path={path} />
      </h3>
      <SNMPButton
        onRefresh={(systemInfo, updatedAt) => {
          // Update only saved values, leaving edits made during the request alone.
          for (const [name, value] of Object.entries(systemInfo)) {
            dispatchFields({ type: 'UPDATE', path: `${path}.${name}`, value, initialValue: value })
          }
          dispatchFields({
            type: 'UPDATE',
            path: 'updatedAt',
            value: updatedAt,
            initialValue: updatedAt,
          })
          setData({ ...data, systemInfo, updatedAt })
          setLastUpdateTime(Date.parse(updatedAt))
          incrementVersionCount()
        }}
      />
    </>
  )
}
