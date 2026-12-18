/** コミットに付いている目印（ブランチ名・タグなど） */
export type Ref =
  | { kind: 'branch'; name: string; isHead: boolean; onRemote: boolean }
  | { kind: 'remote'; name: string }
  | { kind: 'tag'; name: string }
  | { kind: 'detached' }

/** 1 件の記録（コミット） */
export type Commit = {
  hash: string
  parents: string[]
  refs: Ref[]
  author: string
  /** UNIX 秒 */
  time: number
  subject: string
  /** コミットメッセージの 2 行目以降（本文） */
  body: string
}

/** まだ記録していない変更 1 件 */
export type Change = { status: string; path: string }

/** まだアップロードしていない記録があるブランチ 1 本 */
export type BranchSync = {
  name: string
  /** 追いかけているネット上のブランチ（例：origin/main）。なければ null */
  upstream: string | null
  /** ネット上のどこにもない記録の数 */
  unpushed: number
  /** ネット上に同じ名前のブランチがあるか */
  onRemote: boolean
}

/** 途中で止まっている操作 */
export type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/** ほかの作業場所（worktree）1 つ */
export type OtherWorktree = {
  path: string
  branch: string | null
  /** 未コミットの変更の数。調べなかった・調べられなかったときは null */
  changes: number | null
}

/** ペインが表示する Git の状態ひとまとまり */
export type Snapshot =
  | { status: 'loading' }
  | { status: 'not-repo'; message: string }
  | { status: 'empty'; branch: string | null; changes: Change[] }
  | {
      status: 'ok'
      branch: string | null
      commits: Commit[]
      changes: Change[]
      upstream: string | null
      ahead: number
      behind: number
      remotes: string[]
      /** GitHub のリポジトリのページ。GitHub とつながっていなければ null */
      webUrl: string | null
      /** まだ GitHub にアップロードしていない記録（コミットのページがない） */
      unpushed: string[]
      /** 手元だけにあるコミット（どのリモートにもない） */
      localOnly: string[]
      /** リモートだけにあるコミット（手元のブランチにない） */
      remoteOnly: string[]
      /** ネット上のどこにもない記録の数（すべてのブランチをまとめて、重複なし） */
      unpushedTotal: number
      /** まだアップロードしていない記録があるブランチ（いまいるブランチも含む） */
      branches: BranchSync[]
      /** 途中で止まっているマージ・リベースなど。なければ null */
      operation: Operation | null
      /** リモートで削除された追跡先（例：origin/feature）。なければ null */
      upstreamGone: string | null
      /** ブランチの外（detached HEAD）にいるとき、どのブランチ・タグにも入っていないコミットの数 */
      orphans: number
      /** いまのフォルダが作業用のコピー（git worktree add で作ったもの）か */
      linkedWorktree: boolean
      /** ほかの作業場所（worktree） */
      otherWorktrees: OtherWorktree[]
      /** リモートの既定のブランチ名（例：main）。わからなければ null */
      defaultBranch: string | null
      /** 一時保存（stash）の数 */
      stashes: number
      /** 最後にリモートを確認（フェッチ）した時刻（ミリ秒）。わからなければ null */
      fetchedAt: number | null
      loadedAt: number
    }

declare module 'claude-code' {
  interface PluginState {
    'libehub-git-map': {
      snapshot: Shaped<Snapshot>
    }
  }
}
