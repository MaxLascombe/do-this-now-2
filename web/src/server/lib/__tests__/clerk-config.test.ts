import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import * as schema from '@dtn/shared/schema'
import {
  clerkInstanceOf,
  clerkKeyProblems,
  clerkMiddlewareOptions,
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

  it('feeds the middleware options', () => {
    expect(
      clerkMiddlewareOptions({ CLERK_AUTHORIZED_PARTIES: 'https://x.com' }),
    ).toEqual({ authorizedParties: ['https://x.com'] })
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
