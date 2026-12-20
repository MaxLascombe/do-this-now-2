import { readFileSync } from 'node:fs'

import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import * as schema from '@dtn/shared/schema'
import {
  azpAllowed,
  clerkInstanceOf,
  clerkKeyProblems,
  parseAuthorizedParties,
} from '../clerk-config'
import { USER_TABLES } from '../remap-user'

describe('clerkInstanceOf', () => {
  it('reads the instance from the key prefix', () => {
    expect(clerkInstanceOf('pk_test_abc')).toBe('test')
    expect(clerkInstanceOf('sk_live_abc')).toBe('live')
    expect(clerkInstanceOf('nonsense')).toBeNull()
    expect(clerkInstanceOf(undefined)).toBeNull()
  })
})

describe('parseAuthorizedParties', () => {
  it('splits, trims and drops trailing slashes', () => {
    expect(
      parseAuthorizedParties(' https://a.example.com/ , http://localhost:3000'),
    ).toEqual(['https://a.example.com', 'http://localhost:3000'])
  })

  it('is undefined when unset or empty, so the check is skipped', () => {
    expect(parseAuthorizedParties(undefined)).toBeUndefined()
    expect(parseAuthorizedParties(' , ')).toBeUndefined()
  })

  // Regression: passing these to clerkMiddleware 401'd every mobile request.
  it('is not handed to clerkMiddleware, whose check rejects azp-less tokens', () => {
    const start = readFileSync(
      new URL('../../../start.ts', import.meta.url),
      'utf8',
    )
    expect(start).toContain('clerkMiddleware()')
  })
})

describe('azpAllowed', () => {
  const parties = ['https://dothisnow.maxlascombe.com']

  it('lets native-app tokens through: they carry no azp', () => {
    expect(azpAllowed(undefined, parties)).toBe(true)
    expect(azpAllowed(null, parties)).toBe(true)
    expect(azpAllowed('', parties)).toBe(true)
  })

  it('accepts an allowed origin and rejects any other', () => {
    expect(azpAllowed('https://dothisnow.maxlascombe.com', parties)).toBe(true)
    expect(azpAllowed('https://evil.example.com', parties)).toBe(false)
    expect(azpAllowed(42, parties)).toBe(false)
  })

  it('allows everything when no parties are configured', () => {
    expect(azpAllowed('https://anything.example.com', undefined)).toBe(true)
  })
})

describe('clerkKeyProblems', () => {
  it('accepts a matching live pair in production', () => {
    expect(
      clerkKeyProblems({
        VITE_CLERK_PUBLISHABLE_KEY: 'pk_live_x',
        CLERK_SECRET_KEY: 'sk_live_x',
        VERCEL_ENV: 'production',
      }),
    ).toEqual([])
  })

  it('accepts test keys outside production', () => {
    expect(
      clerkKeyProblems({
        VITE_CLERK_PUBLISHABLE_KEY: 'pk_test_x',
        CLERK_SECRET_KEY: 'sk_test_x',
        VERCEL_ENV: 'preview',
      }),
    ).toEqual([])
  })

  it('flags keys from different instances', () => {
    expect(
      clerkKeyProblems({
        VITE_CLERK_PUBLISHABLE_KEY: 'pk_live_x',
        CLERK_SECRET_KEY: 'sk_test_x',
      }),
    ).toHaveLength(1)
  })

  it('flags test keys on a production deploy', () => {
    expect(
      clerkKeyProblems({
        VITE_CLERK_PUBLISHABLE_KEY: 'pk_test_x',
        CLERK_SECRET_KEY: 'sk_test_x',
        VERCEL_ENV: 'production',
      }),
    ).toEqual(['Production deploy is using Clerk development (test) keys'])
  })

  it('flags missing keys', () => {
    expect(clerkKeyProblems({})).toHaveLength(2)
  })
})

describe('USER_TABLES', () => {
  it('covers every table with a user_id column', () => {
    const withUserId = (Object.values(schema) as Array<unknown>)
      .filter((v): v is PgTable => is(v, PgTable))
      .filter((t) => 'userId' in getTableColumns(t))
      .map((t) => getTableName(t))
      .sort()
    const covered = Object.values(USER_TABLES)
      .map((t) => getTableName(t))
      .sort()
    expect(covered).toEqual(withUserId)
  })
})
