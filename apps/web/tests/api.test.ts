import { describe, it, expect } from 'vitest';
import { formatMoney } from '../src/lib/api';

describe('Web utilities', () => {
  it('formats integer cents to USD currency strings accurately', () => {
    expect(formatMoney(0)).toBe('$0.00');
    expect(formatMoney(24900)).toBe('$249.00');
    expect(formatMoney(1999)).toBe('$19.99');
  });
});
