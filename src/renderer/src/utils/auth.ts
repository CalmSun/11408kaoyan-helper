/**
 * 密码哈希工具（P3：从 storage.ts 抽出的纯逻辑，可独立测试）
 *
 * 注意：这是 32 位 Java 风格字符串哈希（djb2 变体），
 * 仅用于本地多档案的"密码"区分，**不是加密、不安全**。
 * 真实安全场景应改用 scrypt / argon2。
 */

export function simpleHash(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(36)
}
