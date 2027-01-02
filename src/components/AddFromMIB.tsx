'use client'

import { Button, CirclePlusIcon, useForm, useModal } from '@payloadcms/ui'
import type { ArrayFieldClientProps } from 'payload'
import { useId } from 'react'

import { MIBBrowser } from './MIBBrowser'

export function AddFromMIB({ path, schemaPath = path, readOnly }: ArrayFieldClientProps) {
  const { addFieldRow, disabled } = useForm()
  const { openModal, modalState, closeModal } = useModal()
  const slug = useId()

  if (readOnly) return null

  return (
    <div>
      <Button
        type="button"
        buttonStyle="ghost"
        icon={<CirclePlusIcon />}
        iconPosition="left"
        margin={false}
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => openModal(slug)}
      >
        Add from MIB
      </Button>
      {modalState[slug]?.isOpen && (
        <MIBBrowser
          slug={slug}
          onAdd={(measurement) => {
            addFieldRow({
              path,
              schemaPath,
              subFieldState: Object.fromEntries(
                Object.entries(measurement).map(([key, value]) => [key, { value }]),
              ),
            })
            closeModal(slug)
          }}
        />
      )}
    </div>
  )
}
