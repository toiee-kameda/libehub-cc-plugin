// いまの状態を「信号」（🟢 安全・🟡 要注意・🔴 対処が必要）にまとめる。
// コミット忘れ・プッシュ忘れに気づいてもらうためのもの。

import type { BranchSync, Snapshot } from '../types'

export type Level = 'ok' | 'caution' | 'alert'

export type Signal = {
  level: Level
  /** 🟢 🟡 🔴 */
  icon: string
  /** 信号の色（文字色） */
  color: string
  /** いちばん伝えたいことをひとこと */
  headline: string
  /** 帯に並べる短い補足 */
  notes: string[]
}

const LOOK: Record<Level, { icon: string; color: string }> = {
  ok: { icon: '🟢', color: '#27ae60' },
  caution: { icon: '🟡', color: '#b7791f' },
  alert: { icon: '🔴', color: '#d93f3f' },
}

const make = (level: Level, headline: string, notes: string[]): Signal => ({ level, ...LOOK[level], headline, notes })

/** 名前が長いブランチは、帯に収まるよう短くする */
export const shortName = (name: string, max = 24) => (name.length > max ? `${name.slice(0, max - 1)}…` : name)

/** 未プッシュのコミットがある「ほかの」ブランチ（いまいるブランチは除く） */
export function otherBranches(s: { branch: string | null; branches: BranchSync[] }): BranchSync[] {
  return s.branches.filter(b => b.name !== s.branch)
}

/** ブランチごとの未プッシュを、1 行の説明にする */
export function branchLine(b: BranchSync): string {
  const where = b.onRemote ? '' : '（リモートにまだないブランチです）'
  return `ブランチ「${b.name}」に ${b.unpushed} 件${where}`
}

export function signalOf(snap: Snapshot): Signal | null {
  if (snap.status === 'loading' || snap.status === 'not-repo') return null

  const n = snap.changes.length
  if (snap.status === 'empty') {
    return n > 0
      ? make('caution', '未コミットの変更があります', [`未コミットの変更 ${n} 件`])
      : make('ok', 'まだコミットが 1 件もありません', [])
  }

  const diverged = snap.upstream !== null && snap.ahead > 0 && snap.behind > 0
  const others = otherBranches(snap)

  const notes: string[] = []
  if (n > 0) notes.push(`未コミットの変更 ${n} 件`)
  if (snap.unpushedTotal > 0) {
    const extra =
      others.length === 0
        ? ''
        : others.length === 1
          ? `（ブランチ「${shortName(others[0]!.name)}」を含む）`
          : `（ほかのブランチ ${others.length} 本を含む）`
    notes.push(`未アップロード（プッシュ） ${snap.unpushedTotal} 件${extra}`)
  }
  if (snap.behind > 0) notes.push(`未取り込み（プル） ${snap.behind} 件`)

  if (diverged) return make('alert', '手元とリモートのコミットが分かれています', notes)
  if (n > 0) return make('caution', '未コミットの変更があります', notes)
  if (snap.unpushedTotal > 0) return make('caution', 'まだアップロード（プッシュ）していないコミットがあります', notes)
  if (snap.behind > 0) return make('caution', 'リモートにまだ取り込んで（プルして）いないコミットがあります', notes)
  if (snap.remotes.length === 0) return make('ok', 'コミット済みです（リモートリポジトリとはつながっていません）', notes)
  return make('ok', 'すべてコミット・アップロード（プッシュ）済みです', notes)
}
