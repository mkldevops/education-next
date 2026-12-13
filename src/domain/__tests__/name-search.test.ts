import { describe, expect, it } from 'vitest'
import { foldText, matchesPersonName, searchWords } from '../name-search'

describe('name search', () => {
  it('folds accents and case', () => {
    expect(foldText('Djaé SAÏD Noël')).toBe('djae said noel')
  })

  it('matches a word typed without its accent', () => {
    expect(matchesPersonName(searchWords('djae'), { name: 'Djaé', lastname: 'Durand' })).toBe(true)
  })

  it('matches an accented word against an unaccented record', () => {
    expect(matchesPersonName(searchWords('Saïd'), { name: 'Lina', lastname: 'SAID' })).toBe(true)
  })

  it('requires every word in the first name or the last name', () => {
    const person = { name: 'Lina Sofia', lastname: 'Durand' }
    expect(matchesPersonName(searchWords('sofia durand'), person)).toBe(true)
    expect(matchesPersonName(searchWords('sofia martin'), person)).toBe(false)
  })
})
