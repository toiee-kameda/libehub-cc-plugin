import { expect, test } from 'claude-code/testing'

import type { Snapshot } from '../types'
import { FETCH_STALE_MS, signalOf } from './signal'

type Ok = Extract<Snapshot, { status: 'ok' }>

const NOW = 1_800_000_000_000

/** すべてコミット・プッシュ済みの、ふつうのリポジトリ */
const base = (over: Partial<Ok> = {}): Ok => ({
  status: 'ok',
  branch: 'main',
  commits: [],
  changes: [],
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  remotes: ['origin'],
  webUrl: null,
  unpushed: [],
  localOnly: [],
  remoteOnly: [],
  unpushedTotal: 0,
  branches: [],
  operation: null,
  upstreamGone: null,
  orphans: 0,
  linkedWorktree: false,
  otherWorktrees: [],
  defaultBranch: 'main',
  stashes: 0,
  fetchedAt: NOW - 60_000,
  loadedAt: NOW,
  ...over,
})

const sig = (over: Partial<Ok> = {}) => signalOf(base(over), NOW)!
const edit = [{ status: ' M', path: 'index.html' }]

test('すべて済んでいれば 🟢 で、頼み方は出さない', () => {
  const s = sig()
  expect(s.level).toBe('ok')
  expect(s.ask).toBe(null)
})

test('未コミットの変更だけなら「変更をコミットして」', () => {
  const s = sig({ changes: edit })
  expect(s.level).toBe('caution')
  expect(s.ask).toBe('変更をコミットして')
})

test('新しいファイルだけなら、入れなくてよいものを確かめる頼み方にする', () => {
  const s = sig({ changes: [{ status: '??', path: 'memo.txt' }] })
  expect(s.headline).toBe('新しいファイルが、まだコミットされていません')
  expect(s.ask).toContain('入れなくてよいファイル')
})

test('未コミットと未プッシュは「コミットして、プッシュして」とつなげる', () => {
  const s = sig({ changes: edit, ahead: 1, unpushedTotal: 1 })
  expect(s.headline).toBe('未コミットの変更があります')
  expect(s.ask).toBe('変更をコミットして、プッシュして')
})

test('未コミットとプル待ちは、コミットしてからプルする', () => {
  expect(sig({ changes: edit, behind: 2 }).ask).toBe('変更をコミットして、リモートの変更をプルして')
})

test('分かれているときは 🔴 で、コミット → プル → プッシュの順に頼む', () => {
  const s = sig({ changes: edit, ahead: 1, behind: 1, unpushedTotal: 1 })
  expect(s.level).toBe('alert')
  expect(s.headline).toBe('手元とリモートのコミットが分かれています')
  expect(s.ask).toBe('変更をコミットして、リモートの変更をプルして、プッシュして')
})

test('マージやリベースが途中なら、ほかの条件より先に 🔴 で知らせる', () => {
  const s = sig({ operation: 'rebase', branch: null, orphans: 3, changes: edit, ahead: 1, behind: 1 })
  expect(s.level).toBe('alert')
  expect(s.headline).toBe('リベース（付け替え）が途中で止まっています')
  expect(s.ask).toContain('続けるか取り消すか')
})

test('操作の目印がなくても、ぶつかっているファイルがあれば 🔴', () => {
  const s = sig({ changes: [{ status: 'UU', path: 'a.txt' }] })
  expect(s.level).toBe('alert')
  expect(s.headline).toBe('ぶつかっている変更（コンフリクト）があります')
})

test('ブランチの外で、どこにも入っていないコミットがあれば 🔴 で、ブランチを作るよう頼む', () => {
  const s = sig({ branch: null, upstream: null, orphans: 2 })
  expect(s.level).toBe('alert')
  expect(s.ask).toBe('いまのコミットを残すために、新しいブランチを作って')
})

test('ブランチの外でも失うものがなければ 🟡 で、既定のブランチに戻るよう頼む', () => {
  const s = sig({ branch: null, upstream: null, defaultBranch: 'develop' })
  expect(s.level).toBe('caution')
  expect(s.ask).toBe('develop ブランチに戻って')
})

test('既定のブランチがほかの作業場所で使われていれば、戻る代わりにブランチを作るよう頼む', () => {
  const s = sig({ branch: null, upstream: null, otherWorktrees: [{ path: '/repo', branch: 'main', changes: 0 }] })
  expect(s.ask).toBe('作業用の新しいブランチを作って')
})

test('リモートにまだないブランチでも、コミットがないうちは 🟢', () => {
  const s = sig({ branch: 'claude/new', upstream: null, linkedWorktree: true })
  expect(s.level).toBe('ok')
})

test('リモートにまだないブランチにコミットができたら、worktree ではプルリクエストまで頼む', () => {
  const branches = [{ name: 'claude/new', upstream: null, unpushed: 2, onRemote: false }]
  const s = sig({ branch: 'claude/new', upstream: null, linkedWorktree: true, branches, unpushedTotal: 2 })
  expect(s.headline).toBe('このブランチは、まだリモートにアップロード（プッシュ）されていません')
  expect(s.ask).toBe('このブランチをプッシュして、プルリクエストを作って')
})

test('リモートのブランチが消えていたら、マージ済みか確かめて戻るよう頼む', () => {
  const s = sig({ branch: 'feature', upstream: null, upstreamGone: 'origin/feature' })
  expect(s.headline).toBe('リモートのブランチ（origin/feature）が削除されています')
  expect(s.ask).toBe('このブランチがマージ済みか確かめて、main ブランチに戻って最新にして')
})

test('worktree でリモートのブランチが消えていたら、作業場所の片付けを相談する', () => {
  const s = sig({ branch: 'feature', upstream: null, upstreamGone: 'origin/feature', linkedWorktree: true })
  expect(s.ask).toContain('作業場所（worktree）を片付けて大丈夫か')
})

test('ほかの作業場所で使っているブランチのプッシュ忘れは、ここでは頼まない', () => {
  const branches = [{ name: 'claude/other', upstream: null, unpushed: 1, onRemote: false }]
  const s = sig({ branches, unpushedTotal: 1, otherWorktrees: [{ path: '/wt', branch: 'claude/other', changes: 0 }] })
  expect(s.level).toBe('ok')
})

test('ほかのブランチのプッシュ忘れは、ブランチ名を挙げて頼む', () => {
  const branches = [{ name: 'draft', upstream: null, unpushed: 1, onRemote: false }]
  const s = sig({ branches, unpushedTotal: 1, changes: edit })
  expect(s.ask).toBe('変更をコミットして、ブランチ「draft」もプッシュして')
})

test('リモートがないとき、コミットがあれば 🟡 でバックアップを頼む', () => {
  const s = sig({ remotes: [], upstream: null, fetchedAt: null })
  expect(s.level).toBe('caution')
  expect(s.ask).toBe('GitHub に非公開のリポジトリを作って、プッシュして')
})

test('リモートがなくても、コミットがまだなければ 🟢', () => {
  expect(signalOf({ status: 'empty', branch: 'main', changes: [] }, NOW)!.level).toBe('ok')
})

test('しばらくフェッチしていなければ 🟡 で確認を促し、プルするときはフェッチの手順を省く', () => {
  const stale = NOW - FETCH_STALE_MS - 1
  const alone = sig({ fetchedAt: stale })
  expect(alone.level).toBe('caution')
  expect(alone.ask).toBe('リモートを確認して（フェッチして）')
  expect(sig({ fetchedAt: stale, ahead: 1, unpushedTotal: 1 }).ask).toBe('リモートを確認して（フェッチして）、プッシュして')
  expect(sig({ fetchedAt: stale, behind: 1 }).ask).toBe('リモートの変更をプルして')
})

test('フェッチした時刻がわからなければ、促さない', () => {
  expect(sig({ fetchedAt: null }).level).toBe('ok')
})

test('一時保存（stash）は補足に出すだけで、信号の色は変えない', () => {
  const s = sig({ stashes: 2 })
  expect(s.level).toBe('ok')
  expect(s.notes).toContain('一時保存（stash） 2 件')
})

test('ほかの作業場所の未コミットの変更は、補足で知らせるだけで、信号の色は変えない', () => {
  const s = sig({
    otherWorktrees: [
      { path: '/wt1', branch: 'claude/a', changes: 3 },
      { path: '/wt2', branch: 'claude/b', changes: 0 },
    ],
  })
  expect(s.level).toBe('ok')
  expect(s.notes).toContain('ほかの作業場所（worktree） 2 個（うち 1 個に未コミットの変更あり）')
})
