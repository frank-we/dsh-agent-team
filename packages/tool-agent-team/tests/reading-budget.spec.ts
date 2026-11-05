/**
 * The reading budget's shared surface.
 *
 * A read decides whether its rendered result fits before the Host acknowledges
 * anything, and both the ordinary batch read and the narrow control read consult
 * the same budget — so the budget itself is pinned here rather than assumed.
 */
import { describe, expect, it } from 'vitest'
import { READING_OUTPUT_BUDGET, fitsReadingBudget } from '../src/reading-budget.ts'

describe('the reading output budget', () => {
  it('is the fixed 32,768-unit cap the tool contract names', () => {
    expect(READING_OUTPUT_BUDGET).toBe(32 * 1024)
  })

  it('accepts a rendered result up to the cap, framing included', () => {
    expect(fitsReadingBudget('')).toBe(true)
    expect(fitsReadingBudget('x'.repeat(READING_OUTPUT_BUDGET - 64))).toBe(true)
  })

  it('refuses a rendered result past the cap, so a read cannot be half-acknowledged', () => {
    expect(fitsReadingBudget('x'.repeat(READING_OUTPUT_BUDGET - 63))).toBe(false)
    expect(fitsReadingBudget('x'.repeat(READING_OUTPUT_BUDGET * 2))).toBe(false)
  })
})
