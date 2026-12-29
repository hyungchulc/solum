import { describe, expect, it } from 'vitest'
import { dataUrlBlob } from './thumbnails'

describe('pictures for the gallery and timeline', () => {
  it('reads the bytes of a base64 data address without a network request', async () => {
    const blob = dataUrlBlob('data:image/webp;base64,' + btoa('RIFF....WEBP'))
    expect(blob.type).toBe('image/webp')
    expect(await blob.text()).toBe('RIFF....WEBP')
  })

  it('reads a plain data address and keeps the type', async () => {
    const blob = dataUrlBlob('data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E')
    expect(blob.type).toBe('image/svg+xml')
    expect(await blob.text()).toContain('<svg')
  })
})
