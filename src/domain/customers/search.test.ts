import { describe, expect, it } from 'vitest'

import { MAX_CUSTOMER_SEARCH, readCustomerSearch } from './search'

const ID = '3f0c1f9e-9f5b-4c55-8a57-0d9f0a4f1c11'

describe('what staff type to find a customer', () => {
  it('is an id, in either case and with spaces around it', () => {
    expect(readCustomerSearch(ID)).toEqual({ by: 'id', id: ID })
    expect(readCustomerSearch(`  ${ID.toUpperCase()} `)).toEqual({
      by: 'id',
      id: ID,
    })
  })

  it('is a whole address, in lower case as sign-in keeps it', () => {
    expect(readCustomerSearch('Jordan.Lee@Example.org')).toEqual({
      by: 'email',
      email: 'jordan.lee@example.org',
    })
  })

  it('is never a part of an address', () => {
    // The first would list a whole company, the second confirms a guess
    for (const part of ['@example.org', 'jordan@', 'a@b@c', 'jordan lee@x']) {
      expect(readCustomerSearch(part), part).toBeNull()
    }
  })

  it('is the start of a name, or of each part of it', () => {
    expect(readCustomerSearch('jor')).toEqual({ by: 'name', words: ['jor'] })
    expect(readCustomerSearch('Lee  jor')).toEqual({
      by: 'name',
      words: ['Lee', 'jor'],
    })
    // Letters of every alphabet, in the form a database compares
    expect(readCustomerSearch('Zoe\u0308')).toEqual({
      by: 'name',
      words: ['Zoë'],
    })
    expect(readCustomerSearch('李小龍')).toEqual({
      by: 'name',
      words: ['李小龍'],
    })
  })

  it('needs three letters', () => {
    for (const little of ['', '  ', 'jo', 'j o', "o'", '...', '-- --']) {
      expect(readCustomerSearch(little), little).toBeNull()
    }
    expect(readCustomerSearch('j ol')).not.toBeNull()
  })

  it('leaves no sign in a word that means something to a text search', () => {
    const search = readCustomerSearch("O'Brien & (Söhne):* | !x <-> \\y")
    expect(search).toEqual({
      by: 'name',
      words: ['O', 'Brien', 'Söhne', 'x', 'y'],
    })
  })

  it('looks for the first six parts of a long name', () => {
    expect(
      readCustomerSearch('Example Bakery and Sons of Utrecht B.V.')
    ).toEqual({
      by: 'name',
      words: ['Example', 'Bakery', 'and', 'Sons', 'of', 'Utrecht'],
    })
  })

  it('refuses what is longer than an address can be', () => {
    expect(readCustomerSearch('a'.repeat(MAX_CUSTOMER_SEARCH + 1))).toBeNull()
  })
})
