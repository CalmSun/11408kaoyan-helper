import { describe, it, expect } from 'vitest'
import { parseLrcLines, parseLyric, estimateWords, type LyricLine } from '../src/renderer/src/utils/lyrics'

describe('parseLrcLines — 标准 LRC', () => {
  it('解析 mm:ss.xx 格式并按时间排序', () => {
    const lines = parseLrcLines([
      '[00:02.50]第二句',
      '[00:01.00]第一句',
      '[01:00]一分钟',
    ].join('\n'))
    expect(lines.map(l => l.text)).toEqual(['第一句', '第二句', '一分钟'])
    expect(lines[0].time).toBe(1)
    expect(lines[1].time).toBe(2.5)
    expect(lines[2].time).toBe(60)
  })

  it('支持冒号或点作为秒/毫秒分隔符', () => {
    const a = parseLrcLines('[00:01.23]点分隔')
    const b = parseLrcLines('[00:01:23]冒号分隔')
    expect(a[0].time).toBeCloseTo(1.23)
    expect(b[0].time).toBeCloseTo(1.23)
  })

  it('忽略空行与不匹配的行，空输入返回空数组', () => {
    expect(parseLrcLines('')).toEqual([])
    expect(parseLrcLines('这不是歌词')).toEqual([])
    expect(parseLrcLines('\n\n[00:01.00]有效\ngarbage\n')).toHaveLength(1)
  })
})

describe('parseLrcLines — 逐字 yrc', () => {
  it('解析 [起始,时长](起始,时长,0)字 结构', () => {
    const yrc = '[1000,800](1000,300,0)你(1300,500,0)好'
    const lines = parseLrcLines(yrc)
    expect(lines).toHaveLength(1)
    expect(lines[0].text).toBe('你好')
    expect(lines[0].time).toBe(1)
    expect(lines[0].words).toEqual([
      { time: 1, duration: 0.3, text: '你' },
      { time: 1.3, duration: 0.5, text: '好' },
    ])
  })

  it('忽略带额外参数的逐字标记', () => {
    const yrc = '[2000,1000](2000,400,7,extra)A(2400,600,7)B'
    const lines = parseLrcLines(yrc)
    expect(lines[0].text).toBe('AB')
    expect(lines[0].words).toHaveLength(2)
  })
})

describe('estimateWords — 逐字估算兜底', () => {
  it('为无逐字数据的行按字符估算时间轴', () => {
    const lines: LyricLine[] = [
      { time: 1, text: 'abc' },
      { time: 3, text: 'next' },
    ]
    estimateWords(lines)
    expect(lines[0].words).toHaveLength(3)
    expect(lines[0].words![0].time).toBe(1)
    expect(lines[0].words![2].time).toBeLessThan(3)
    // 空白字符权重更低
    expect(lines[1].words).toHaveLength(4)
  })

  it('不覆盖已有的真实逐字数据', () => {
    const lines: LyricLine[] = [{
      time: 1,
      text: '你好',
      words: [{ time: 1, duration: 0.5, text: '你' }],
    }]
    estimateWords(lines)
    expect(lines[0].words).toHaveLength(1)
    expect(lines[0].words![0].text).toBe('你')
  })

  it('末尾行使用默认 span 估算', () => {
    const lines: LyricLine[] = [{ time: 5, text: 'hi' }]
    estimateWords(lines)
    expect(lines[0].words).toHaveLength(2)
    expect(lines[0].words![0].duration).toBeGreaterThan(0)
  })
})

describe('parseLyric — 翻译合并', () => {
  it('按时间就近匹配翻译（容差 300ms）', () => {
    const lines = parseLyric(
      '[00:01.00]Hello',
      '[00:01.20]你好',
    )
    expect(lines[0].text).toBe('Hello')
    expect(lines[0].trans).toBe('你好')
  })

  it('超出容差时不匹配翻译', () => {
    const lines = parseLyric(
      '[00:01.00]Hello',
      '[00:02.00]太远了',
    )
    expect(lines[0].trans).toBeUndefined()
  })

  it('相同文本不重复作为翻译', () => {
    const lines = parseLyric('[00:01.00]Hello', '[00:01.00]Hello')
    expect(lines[0].trans).toBeUndefined()
  })

  it('无翻译时也生成逐字时间轴', () => {
    const lines = parseLyric('[00:01.00]test')
    expect(lines[0].words).toHaveLength(4)
  })

  it('翻译为空时与无翻译行为一致', () => {
    const lines = parseLyric('[00:01.00]test', '')
    expect(lines[0].words).toHaveLength(4)
  })
})
