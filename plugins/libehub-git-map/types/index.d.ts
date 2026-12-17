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
}

/** まだ記録していない変更 1 件 */
export type Change = { status: string; path: string }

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
      loadedAt: number
    }

/** 選んだ記録の詳しい中身 */
export type Detail = { hash: string; body: string; files: Change[] }

declare module 'claude-code' {
  interface PluginState {
    'libehub-git-map': {
      snapshot: Shaped<Snapshot>
      selected: string
      detail: Shaped<Detail | null>
      showGuide: boolean
    }
  }
}
