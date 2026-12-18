// いまの状態を「信号」（🟢 安全・🟡 要注意・🔴 対処が必要）にまとめる。
// コミット忘れ・プッシュ忘れに気づいてもらい、Claude への頼み方の例も添える。
//
// 組み合わせごとに判定を作ると数が爆発するので、状況を「条件」に分けて調べる。
// - 信号の色は、当てはまる条件のうち、いちばん重いもの
// - 見出しは、優先順位がいちばん上の条件のもの
// - 🟡 の頼み方は、当てはまる条件の「手順」を、コミット → フェッチ → プル → プッシュの順につなげて作る
//   （その条件だけで完結する頼み方を持つ条件が先頭なら、それを使う）

import type { BranchSync, Operation, Snapshot } from '../types'
import { relativeTime } from './graph'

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
  /** Claude への頼み方の例（🟢 のときは null） */
  ask: string | null
}

const LOOK: Record<Level, { icon: string; color: string }> = {
  ok: { icon: '🟢', color: '#27ae60' },
  caution: { icon: '🟡', color: '#b7791f' },
  alert: { icon: '🔴', color: '#d93f3f' },
}

const RANK: Record<Level, number> = { ok: 0, caution: 1, alert: 2 }

/** この時間より前にリモートを確認（フェッチ）したきりなら、確認を促す */
export const FETCH_STALE_MS = 24 * 60 * 60 * 1000

const OPERATION_NAME: Record<Operation, string> = {
  merge: 'マージ（合流）',
  rebase: 'リベース（付け替え）',
  'cherry-pick': 'チェリーピック（コミットの取り込み）',
  revert: 'リバート（コミットの取り消し）',
}

/** 頼み方の手順の順番 */
const STEP = { commit: 1, fetch: 2, pull: 3, push: 4, pushOthers: 5, remote: 6 } as const

type Found = {
  level: Exclude<Level, 'ok'>
  headline: string
  /** その条件だけで完結する頼み方（あれば、ほかの手順とはつなげない） */
  ask?: string
}

/** 名前が長いブランチは、帯に収まるよう短くする */
export const shortName = (name: string, max = 24) => (name.length > max ? `${name.slice(0, max - 1)}…` : name)

/** 未プッシュのコミットがある「ほかの」ブランチ（いまいるブランチは除く） */
export function otherBranches(s: { branch: string | null; branches: BranchSync[] }): BranchSync[] {
  return s.branches.filter(b => b.name !== s.branch)
}

/** ブランチごとの未プッシュを、1 行の説明にする */
export function branchLine(b: BranchSync, inOtherWorktree = false): string {
  const where = b.onRemote ? '' : '（リモートにまだないブランチです）'
  const busy = inOtherWorktree ? '（ほかの作業場所（worktree）で使用中）' : ''
  return `ブランチ「${b.name}」に ${b.unpushed} 件${where}${busy}`
}

/** ほかの作業場所（worktree）で使っているブランチの名前 */
export function busyBranches(snap: Extract<Snapshot, { status: 'ok' }>): Set<string> {
  return new Set(snap.otherWorktrees.map(w => w.branch).filter((b): b is string => !!b))
}

const make = (level: Level, headline: string, notes: string[], ask: string | null): Signal => ({
  level,
  ...LOOK[level],
  headline,
  notes,
  ask,
})

export function signalOf(snap: Snapshot, now = Date.now()): Signal | null {
  if (snap.status === 'loading' || snap.status === 'not-repo') return null

  const n = snap.changes.length
  if (snap.status === 'empty') {
    return n > 0
      ? make('caution', '未コミットの変更があります', [`未コミットの変更 ${n} 件`], '変更をコミットして')
      : make('ok', 'まだコミットが 1 件もありません', [], null)
  }

  const found: Found[] = []
  const steps = new Map<number, string>()
  const notes: string[] = []

  const busy = busyBranches(snap)
  const others = otherBranches(snap)
  const pushable = others.filter(b => !busy.has(b.name))
  const current = snap.branches.find(b => b.name === snap.branch)
  const conflicts = snap.changes.filter(c => /^(UU|AA|DD|AU|UA|DU|UD)$/.test(c.status)).length
  const hasRemote = snap.remotes.length > 0
  // 既定のブランチ（main など）が、ほかの作業場所で使われていると、ここでは切り替えられない
  const def = snap.defaultBranch ?? 'main'
  const cannotSwitch = snap.linkedWorktree || busy.has(def)

  // --- 補足（帯に並べる） ---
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
  if (snap.linkedWorktree) notes.push('作業用のコピー（worktree）で作業中')
  if (snap.otherWorktrees.length > 0) {
    // 別の会話で作業中かもしれないので、色は変えずに補足で知らせる
    const dirty = snap.otherWorktrees.filter(w => (w.changes ?? 0) > 0).length
    notes.push(`ほかの作業場所（worktree） ${snap.otherWorktrees.length} 個${dirty > 0 ? `（うち ${dirty} 個に未コミットの変更あり）` : ''}`)
  }
  if (snap.stashes > 0) notes.push(`一時保存（stash） ${snap.stashes} 件`)

  // --- 🔴 対処が必要 ---
  // 1. マージ・リベースなどが途中で止まっている
  if (snap.operation || conflicts > 0) {
    const name = snap.operation ? OPERATION_NAME[snap.operation] : 'マージ（合流）'
    found.push({
      level: 'alert',
      headline: snap.operation ? `${name}が途中で止まっています` : 'ぶつかっている変更（コンフリクト）があります',
      ask: `途中になっている${name}の状況を説明して、続けるか取り消すか一緒に決めて`,
    })
  }
  // 2. 手元とリモートで、別々のコミットが進んでいる（頼み方は下の手順をつなげて作る）
  if (snap.upstream !== null && snap.ahead > 0 && snap.behind > 0) {
    found.push({ level: 'alert', headline: '手元とリモートのコミットが分かれています' })
  }
  // 3. ブランチの外で作ったコミットが、どこにも入っていない（切り替えると見失う）
  if (!snap.branch && snap.orphans > 0) {
    found.push({
      level: 'alert',
      headline: 'どのブランチにも入っていないコミットがあります',
      ask: 'いまのコミットを残すために、新しいブランチを作って',
    })
  }

  // --- 🟡 要注意 ---
  // 4. 未コミットの変更
  if (n > 0 && conflicts === 0) {
    const newOnly = snap.changes.every(c => c.status === '??')
    found.push({ level: 'caution', headline: newOnly ? '新しいファイルが、まだコミットされていません' : '未コミットの変更があります' })
    steps.set(STEP.commit, newOnly ? '新しいファイルをコミットして（入れなくてよいファイルがあれば先に教えて）' : '変更をコミットして')
  }
  // 5. リモートの変更をまだ取り込んでいない
  if (snap.behind > 0) {
    found.push({ level: 'caution', headline: 'リモートにまだ取り込んで（プルして）いないコミットがあります' })
    steps.set(STEP.pull, 'リモートの変更をプルして')
  }
  // 6. いまのブランチに、まだプッシュしていないコミット
  if (snap.upstream !== null && snap.ahead > 0) {
    found.push({ level: 'caution', headline: 'まだアップロード（プッシュ）していないコミットがあります' })
    steps.set(STEP.push, 'プッシュして')
  }
  // 7. いまのブランチが、まだリモートにない（コミットがないうちは 🟢 のまま）
  if (hasRemote && snap.branch && snap.upstream === null && !snap.upstreamGone && (current?.unpushed ?? 0) > 0) {
    found.push({ level: 'caution', headline: 'このブランチは、まだリモートにアップロード（プッシュ）されていません' })
    steps.set(STEP.push, snap.linkedWorktree ? 'このブランチをプッシュして、プルリクエストを作って' : 'このブランチをリモートにプッシュして')
  }
  // 8. 追いかけていたリモートのブランチが消されている（プルリクエストのマージ後によくある）
  if (snap.upstreamGone) {
    found.push({
      level: 'caution',
      headline: `リモートのブランチ（${shortName(snap.upstreamGone)}）が削除されています`,
      ask: cannotSwitch
        ? 'このブランチがマージ済みか確かめて、この作業場所（worktree）を片付けて大丈夫か教えて'
        : `このブランチがマージ済みか確かめて、${def} ブランチに戻って最新にして`,
    })
  }
  // 9. ほかのブランチのプッシュ忘れ（ほかの作業場所で使っているブランチは、そちらに任せる）
  if (pushable.length > 0) {
    found.push({ level: 'caution', headline: 'ほかのブランチに、まだアップロード（プッシュ）していないコミットがあります' })
    steps.set(
      STEP.pushOthers,
      pushable.length === 1 ? `ブランチ「${pushable[0]!.name}」もプッシュして` : `ほかのブランチ ${pushable.length} 本もプッシュして`,
    )
  }
  // 10. ブランチの外にいる（失うものはない）
  if (!snap.branch && snap.orphans === 0 && !snap.operation) {
    found.push({
      level: 'caution',
      headline: 'ブランチの外（特定のコミット）にいます',
      ask: cannotSwitch ? '作業用の新しいブランチを作って' : `${def} ブランチに戻って`,
    })
  }
  // 11. リモートがない（コミットはあるのに、このパソコンの中にしかない）
  if (!hasRemote) {
    found.push({ level: 'caution', headline: 'リモート（GitHub など）にバックアップがありません' })
    steps.set(STEP.remote, 'GitHub に非公開のリポジトリを作って、プッシュして')
  }
  // 12. しばらくリモートを確認（フェッチ）していない
  if (hasRemote && snap.fetchedAt !== null && now - snap.fetchedAt > FETCH_STALE_MS) {
    notes.push(`最後のリモート確認（フェッチ）は${relativeTime(snap.fetchedAt / 1000, now)}`)
    found.push({ level: 'caution', headline: 'しばらくリモートを確認（フェッチ）していません' })
    steps.set(STEP.fetch, 'リモートを確認して（フェッチして）')
  }

  const top = found.reduce<Found | undefined>((best, f) => (!best || RANK[f.level] > RANK[best.level] ? f : best), undefined)
  if (!top) {
    const headline = hasRemote ? 'すべてコミット・アップロード（プッシュ）済みです' : 'コミット済みです'
    return make('ok', headline, notes, null)
  }

  // プルするならフェッチもされるので、フェッチの手順は省く
  if (steps.has(STEP.pull)) steps.delete(STEP.fetch)
  const flow = [...steps.entries()].sort(([a], [b]) => a - b).map(([, text]) => text)
  const ask = top.ask ?? (flow.length > 0 ? flow.join('、') : null)
  return make(top.level, top.headline, notes, ask)
}
