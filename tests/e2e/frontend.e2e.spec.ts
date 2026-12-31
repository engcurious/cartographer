import { test, expect } from '@playwright/test'

test.describe('Frontend', () => {
  test('redirects the homepage to the admin panel', async ({ request }) => {
    const response = await request.get('http://localhost:3000', { maxRedirects: 0 })

    expect(response.status()).toBe(307)
    expect(response.headers().location).toBe('/admin')
  })
})
