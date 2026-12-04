import { expect, test } from '@playwright/test'

test('login page renders with a document title and favicon', async ({ page }) => {
  await page.goto('/login')
  await expect(page).toHaveTitle(/Sign in · Mercury FM/)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg')
  await expect(page.locator('input[type="email"]')).toBeVisible()
})

test('login fields identify organization and credentials for browser autofill', async ({ page }) => {
  await page.goto('/login')
  await expect(page.locator('#organization-id')).toHaveAttribute('autocomplete', 'organization')
  await expect(page.locator('#email')).toHaveAttribute('name', 'username')
  await expect(page.locator('#email')).toHaveAttribute('autocomplete', 'username')
  await expect(page.locator('#password')).toHaveAttribute('name', 'password')
  await expect(page.locator('#password')).toHaveAttribute('autocomplete', 'current-password')
})

test('login restores a saved organization ID for the autofilled email', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('mercuryfm:saved-organization:user%40example.com', 'mercury_hotel')
  })
  await page.goto('/login')
  await page.locator('#email').fill('user@example.com')
  await expect(page.locator('#organization-id')).toHaveValue('mercury_hotel')
  await expect(page.locator('#remember-organization')).toBeChecked()
})

test('signup page renders its invite code field', async ({ page }) => {
  await page.goto('/signup')
  await expect(page).toHaveTitle(/Create account · Mercury FM/)
  await expect(page.locator('#signup-invite')).toBeVisible()
})

test('unknown routes render the 404 page', async ({ page }) => {
  await page.goto('/this-page-does-not-exist')
  await expect(page).toHaveTitle(/Page not found · Mercury FM/)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
})
