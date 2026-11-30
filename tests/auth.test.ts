import { describe, it, expect } from 'vitest'
import { simpleHash } from '../src/renderer/src/utils/auth'

describe('simpleHash — 本地档案密码哈希', () => {
  it('相同输入产生相同哈希', () => {
    expect(simpleHash('password')).toBe(simpleHash('password'))
  })

  it('不同输入通常产生不同哈希', () => {
    expect(simpleHash('abc')).not.toBe(simpleHash('abd'))
    expect(simpleHash('1234')).not.toBe(simpleHash('4321'))
  })

  it('空字符串返回稳定值', () => {
    expect(simpleHash('')).toBe('0')
  })

  it('返回非负的 base36 字符串', () => {
    for (const s of ['a', 'abc', '密码', '12345678', '~!@#$%']) {
      const h = simpleHash(s)
      expect(h).toMatch(/^[0-9a-z]+$/)
      expect(Number.isNaN(parseInt(h, 36))).toBe(false)
    }
  })

  it('对 Unicode 字符同样有效', () => {
    expect(simpleHash('考研助手')).toBe(simpleHash('考研助手'))
    expect(simpleHash('考研助手')).not.toBe(simpleHash('考研'))
  })
})
