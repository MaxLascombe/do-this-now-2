import { describe, expect, it } from 'vitest'

import { clerkAppearance } from '../clerk-appearance'

describe('clerkAppearance', () => {
  it('uses no pre-Core-3 variable names (Clerk ignores them silently)', () => {
    const legacy = [
      'colorText',
      'colorTextSecondary',
      'colorTextOnPrimaryBackground',
      'colorInputBackground',
      'colorInputText',
      'colorAlphaShade',
    ]
    for (const key of legacy) {
      expect(Object.keys(clerkAppearance.variables)).not.toContain(key)
    }
  })

  it('sets every color a dark card needs to be legible', () => {
    const v = clerkAppearance.variables
    expect(v.colorBackground).toBeTruthy()
    expect(v.colorForeground).toBeTruthy()
    expect(v.colorMutedForeground).toBeTruthy()
    expect(v.colorInput).toBeTruthy()
    expect(v.colorInputForeground).toBeTruthy()
    expect(v.colorPrimaryForeground).toBeTruthy()
    // Clerk's default neutral is black, which hides borders and dividers.
    expect(v.colorNeutral.toLowerCase()).not.toMatch(/^(black|#000(000)?)$/)
  })
})
