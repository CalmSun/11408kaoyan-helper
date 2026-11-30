/**
 * 歌词解析工具（P3：从 music store 抽出的纯逻辑，可独立测试）
 *
 * 支持两种格式：
 * - 标准 LRC：`[mm:ss.xx]文本`
 * - 逐字 yrc：`[起始ms,时长ms](起始ms,时长ms,0)字(…)`（网易云逐字歌词）
 */

/** v3.6.8：逐字歌词中的一个字/词（时间与持续时长均为秒） */
export interface LyricWord {
  time: number
  duration: number
  text: string
}

/** v3.6.8：一行歌词，可携带翻译与逐字时间轴 */
export interface LyricLine {
  time: number
  text: string
  trans?: string
  words?: LyricWord[]
}

/**
 * v3.6.8：解析歌词，同时支持两种格式
 */
export function parseLrcLines(content: string): LyricLine[] {
  const lines: LyricLine[] = []
  if (!content) return lines
  for (const raw of content.split('\n')) {
    const text = raw.trim()
    if (!text) continue
    // 逐字 yrc
    const ym = text.match(/^\[(\d+),(\d+)\](.*)$/)
    if (ym) {
      const start = parseInt(ym[1], 10) / 1000
      const body = ym[3] || ''
      const words: LyricWord[] = []
      let plain = ''
      const wr = /\((\d+),(\d+)(?:,[^)]*)?\)([^()]*)/g
      let wm: RegExpExecArray | null
      while ((wm = wr.exec(body)) !== null) {
        const wText = wm[3]
        if (!wText) continue
        words.push({
          time: parseInt(wm[1], 10) / 1000,
          duration: parseInt(wm[2], 10) / 1000,
          text: wText
        })
        plain += wText
      }
      if (plain.trim()) lines.push({ time: start, text: plain.trim(), words })
      continue
    }
    // 标准 LRC
    const lm = text.match(/^\[(\d{1,2}):(\d{2})(?:[.:](\d{2,3}))?\]\s*(.*)$/)
    if (lm) {
      const min = parseInt(lm[1], 10)
      const sec = parseInt(lm[2], 10)
      const ms = lm[3] ? parseInt(lm[3].padEnd(3, '0'), 10) : 0
      const body = (lm[4] || '').trim()
      if (body) lines.push({ time: min * 60 + sec + ms / 1000, text: body })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

/**
 * v3.6.8：无逐字时间轴时的估算兜底。
 * 按「本行到下一行」的时长把字符均分（空白权重更低），保证卡拉OK一定能逐字点亮。
 * 有真实 yrc 数据的行不会被覆盖。
 */
export function estimateWords(lines: LyricLine[]): void {
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i]
    if (cur.words && cur.words.length) continue
    const text = cur.text
    if (!text) continue
    const next = lines[i + 1]
    const end = next ? next.time : cur.time + Math.min(8, Math.max(2, text.length * 0.25))
    const span = Math.max(0.6, end - cur.time)
    const chars = Array.from(text)
    const weights = chars.map(ch => (/\s/.test(ch) ? 0.35 : 1))
    const total = weights.reduce((a, b) => a + b, 0) || 1
    let t = cur.time
    const words: LyricWord[] = []
    for (let k = 0; k < chars.length; k++) {
      const w = (weights[k] / total) * span
      words.push({ time: t, duration: w, text: chars[k] })
      t += w
    }
    cur.words = words
  }
}

/** v3.6.8：解析并合并翻译歌词（按时间就近匹配，容差 300ms） */
export function parseLyric(content: string, translation?: string): LyricLine[] {
  const lines = parseLrcLines(content)
  if (!translation || lines.length === 0) {
    estimateWords(lines)
    return lines
  }
  const transLines = parseLrcLines(translation)
  if (transLines.length === 0) return lines
  let j = 0
  for (const line of lines) {
    while (j < transLines.length && transLines[j].time < line.time - 0.3) j++
    const cand = transLines[j]
    if (cand && Math.abs(cand.time - line.time) <= 0.3 && cand.text !== line.text) {
      line.trans = cand.text
    }
  }
  estimateWords(lines)
  return lines
}
