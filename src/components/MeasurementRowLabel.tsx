'use client'

import { useRowLabel } from '@payloadcms/ui'

export function MeasurementRowLabel() {
  const { data, rowNumber = 0 } = useRowLabel<{ name?: string }>()
  return data.name?.trim() || `Measurement ${rowNumber + 1}`
}
