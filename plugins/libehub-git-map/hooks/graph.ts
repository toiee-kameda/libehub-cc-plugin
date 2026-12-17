// Git の出力を読み取り、線で描く地図（SVG）を組み立てる部分。
// ここには画面や git の実行は含めず、テストしやすい純粋な関数だけを置く。

import type { Change, Commit, Ref } from '../types'

// ---------------------------------------------------------------------------
// 色
// ---------------------------------------------------------------------------

/**
 * 色は「そのコミットがどこにあるか」だけを表す。ブランチは線の位置と名前で見分ける。
 * here（いまここ）のオレンジは、ほかのことには使わない
 */
export const COLORS = { local: '#2f6fdb', remote: '#8e4ec6', both: '#8a8880', here: '#e8590c' } as const

/** コミットがある場所：手元だけ（未プッシュ）・リモートだけ（未プル）・両方 */
export type Place = 'local' | 'remote' | 'both'

export function placeOf(hash: string, localOnly?: ReadonlySet<string>, remoteOnly?: ReadonlySet<string>): Place {
  return localOnly?.has(hash) ? 'local' : remoteOnly?.has(hash) ? 'remote' : 'both'
}

// ---------------------------------------------------------------------------
// git log の読み取り
// ---------------------------------------------------------------------------

/** git log に渡す書式。項目の区切りは 0x1f、記録の区切りは 0x1e（本文には改行があるため） */
export const LOG_FORMAT = '%H%x1f%P%x1f%D%x1f%an%x1f%at%x1f%s%x1f%b%x1e'

/** %D（例: "HEAD -> main, origin/main, tag: v1.0"）を目印の一覧にする */
export function parseRefs(decoration: string, remotes: string[]): Ref[] {
  const branches: Extract<Ref, { kind: 'branch' }>[] = []
  const remoteRefs: string[] = []
  const tags: Ref[] = []
  let detached = false
  for (const raw of decoration.split(', ').map(s => s.trim()).filter(Boolean)) {
    if (raw === 'refs/stash' || raw.startsWith('refs/')) continue // 一時退避（stash）などは表示しない
    else if (raw === 'HEAD') detached = true
    else if (raw.startsWith('HEAD -> ')) branches.push({ kind: 'branch', name: raw.slice(8), isHead: true, onRemote: false })
    else if (raw.startsWith('tag: ')) tags.push({ kind: 'tag', name: raw.slice(5) })
    else if (remotes.some(r => raw.startsWith(`${r}/`))) {
      if (!raw.endsWith('/HEAD')) remoteRefs.push(raw)
    } else branches.push({ kind: 'branch', name: raw, isHead: false, onRemote: false })
  }
  const lone: Ref[] = []
  for (const full of remoteRefs) {
    const local = branches.find(b => b.name === full.slice(full.indexOf('/') + 1))
    if (local) local.onRemote = true
    else lone.push({ kind: 'remote', name: full })
  }
  return [...(detached ? [{ kind: 'detached' } as const] : []), ...branches, ...lone, ...tags]
}

export function parseLog(stdout: string, remotes: string[]): Commit[] {
  return stdout
    .split('\x1e')
    .map(record => record.replace(/^\n+/, ''))
    .filter(Boolean)
    .map(record => {
      const [hash = '', parents = '', deco = '', author = '', time = '0', subject = '', ...body] = record.split('\x1f')
      return {
        hash,
        parents: parents.split(' ').filter(Boolean),
        refs: parseRefs(deco, remotes),
        author,
        time: Number(time) || 0,
        subject,
        body: body.join(' ').trim(),
      }
    })
}

/** git status --porcelain の 1 行を「変更 1 件」にする */
export function parseStatus(stdout: string): Change[] {
  return stdout
    .split('\n')
    .filter(line => line.length > 3)
    .map(line => {
      const code = line.slice(0, 2)
      const path = line.slice(3).replace(/^"|"$/g, '')
      const status = code === '??' ? 'A' : code.includes('D') ? 'D' : code.includes('R') ? 'R' : code.includes('A') ? 'A' : 'M'
      return { status, path: path.includes(' -> ') ? path.split(' -> ')[1]! : path }
    })
}

/**
 * リモートの URL から GitHub のページの URL を作る。GitHub でなければ null。
 * URL に含まれるユーザー名やトークンは、結果に残さない。
 */
export function githubUrl(remote: string): string | null {
  const m = /^(?:git@github\.com:|(?:https?|ssh|git):\/\/(?:[^/@]+@)?github\.com(?::\d+)?\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim())
  return m ? `https://github.com/${m[1]}/${m[2]}` : null
}

/**
 * ツールチップに出すメッセージの上限（SVG に入れた後の文字数）。
 * 20 行ぶんを 1 枚の画像にしても SVG_LIMIT を超えない長さにする
 */
const TIP_LIMIT = 4000

/** 長すぎるメッセージを、文字の途中で壊さずに切る */
function clipTip(message: string): string {
  let out = ''
  let size = 0
  for (const ch of message) {
    size += xml(ch).length
    if (size > TIP_LIMIT) return `${out}…`
    out += ch
  }
  return out
}

/** 変更の種類を日本語で */
export function changeLabel(status: string): string {
  switch (status) {
    case 'A':
      return '新規'
    case 'D':
      return '削除'
    case 'R':
      return '名前変更'
    case 'C':
      return '複製'
    default:
      return '変更'
  }
}

// ---------------------------------------------------------------------------
// 日付を日本語で
// ---------------------------------------------------------------------------

/** 「3日前」のような言い方 */
export function relativeTime(unixSec: number, nowMs = Date.now()): string {
  const sec = Math.max(0, Math.floor(nowMs / 1000 - unixSec))
  if (sec < 60) return 'たった今'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}分前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}時間前`
  const day = Math.floor(hour / 24)
  if (day === 1) return '昨日'
  if (day < 7) return `${day}日前`
  if (day < 30) return `${Math.floor(day / 7)}週間前`
  if (day < 365) return `${Math.floor(day / 30)}か月前`
  return `${Math.floor(day / 365)}年前`
}

/** 「2026年12月17日 16:20」 */
export function fullDate(unixSec: number): string {
  const d = new Date(unixSec * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ---------------------------------------------------------------------------
// 線の配置（レーン計算）
// ---------------------------------------------------------------------------

/**
 * 子から親へ向かう 1 本の線。
 * fromRow の点から出て、lane の縦線を下り、toRow の点（toCol）に入る。
 * 親が表示範囲より下にあるときは toRow が行数と同じになる（下端へ抜ける）。
 */
export type Edge = { fromRow: number; fromCol: number; lane: number; toRow: number; toCol: number }

export type Layout = { cols: number[]; edges: Edge[]; lanes: number }

export function layout(commits: Commit[]): Layout {
  const lanes: (string | null)[] = []
  const cols: number[] = []
  const edges: Edge[] = []
  let pending: { fromRow: number; fromCol: number; lane: number; hash: string }[] = []
  let maxLanes = 1

  commits.forEach((c, row) => {
    let col = lanes.indexOf(c.hash)
    if (col < 0) {
      // まだ誰からも指されていない先頭（ブランチの先端）
      col = lanes.indexOf(null)
      if (col < 0) col = lanes.length
    }
    // この記録を待っていた線はここで終わる
    lanes.forEach((h, j) => {
      if (h === c.hash) lanes[j] = null
    })
    cols[row] = col
    pending = pending.filter(p => {
      if (p.hash !== c.hash) return true
      edges.push({ fromRow: p.fromRow, fromCol: p.fromCol, lane: p.lane, toRow: row, toCol: col })
      return false
    })

    c.parents.forEach((parent, i) => {
      let lane: number
      if (i === 0) {
        // 1 番目の親は同じ線の上でまっすぐ続ける
        lane = col
      } else {
        // 合流（マージ）元：すでに線があればそこへ、なければ空いている線へ
        lane = lanes.indexOf(parent)
        if (lane < 0) {
          lane = lanes.findIndex((h, j) => h === null && j !== col)
          if (lane < 0) lane = Math.max(lanes.length, col + 1)
        }
      }
      while (lanes.length <= lane) lanes.push(null)
      lanes[lane] = parent
      pending.push({ fromRow: row, fromCol: col, lane, hash: parent })
    })
    maxLanes = Math.max(maxLanes, lanes.length, col + 1)
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
  })

  // 表示範囲より古い親へ向かう線は下端へ抜ける
  for (const p of pending) edges.push({ fromRow: p.fromRow, fromCol: p.fromCol, lane: p.lane, toRow: commits.length, toCol: p.lane })

  return { cols, edges, lanes: maxLanes }
}

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

/** SVG の中に文字を安全に入れる */
export function xml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    // XML で使えない制御文字を落とす
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

/** 文字のおおよその幅（px）。全角は 1 文字ぶん、半角は 0.6 文字ぶん */
export function textWidth(text: string, size: number): number {
  let w = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    w += code > 0x2e80 ? size : code > 0x7f ? size * 0.8 : size * 0.6
  }
  return w
}

/** 幅に収まらない文字を「…」で切る */
export function clipText(text: string, size: number, max: number): string {
  if (textWidth(text, size) <= max) return text
  let out = ''
  for (const ch of text) {
    if (textWidth(out + ch + '…', size) > max) break
    out += ch
  }
  return out + '…'
}

/** SVG に許される最大の長さ（文字数） */
export const SVG_LIMIT = 131072

export type GraphOptions = {
  commits: Commit[]
  /** 未コミットの変更の件数（0 なら一番上の行を出さない） */
  changes: number
  /** 横幅（px） */
  width: number
  /** 横にリンクで ID を出すコミット。図の中の ID は省く */
  linked?: ReadonlySet<string>
  /** 手元だけにあるコミット（未プッシュ） */
  localOnly?: ReadonlySet<string>
  /** リモートだけにあるコミット（未プル） */
  remoteOnly?: ReadonlySet<string>
  now?: number
}

const ROW = 44
const LANE = 18
const PAD = 14
const FONT = "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', 'Yu Gothic UI', sans-serif"

const STYLE = `
.card{fill:#ffffff;stroke:rgba(0,0,0,.08)}.t{fill:#1f1e1d}.m{fill:#73726c}.ring{stroke:#ffffff}.hole{fill:#ffffff}
.bg{fill:transparent}.row:hover .bg{fill:rgba(128,128,128,.12)}
.wip{stroke:${COLORS.local}}.rt{fill:${COLORS.remote}}
@media (prefers-color-scheme: dark){.card{fill:#1f1e1d;stroke:rgba(255,255,255,.1)}.t{fill:#f0eee6}.m{fill:#a6a39a}.ring{stroke:#1f1e1d}.hole{fill:#1f1e1d}.rt{fill:#c39be6}}
`

type Pill = { text: string; fill: string; color: string; stroke?: string; cls?: string }

// SVG は画像として描かれるため、カラー絵文字は表示されないことがある。
// ラベルには絵文字を使わず、☁ ◆ ● のような記号だけを使う。
function pillsOf(c: Commit): Pill[] {
  const out: Pill[] = []
  const here = c.refs.some(r => r.kind === 'detached' || (r.kind === 'branch' && r.isHead))
  if (here) out.push({ text: '● いまここ', fill: COLORS.here, color: '#ffffff' })
  // 手元の名前は青の塗り、リモートの名前は紫の枠
  const remote = (text: string): Pill => ({ text, fill: 'none', color: COLORS.remote, stroke: COLORS.remote, cls: 'rt' })
  for (const r of c.refs) {
    if (r.kind === 'branch') {
      out.push({ text: r.name, fill: COLORS.local, color: '#ffffff' })
      if (r.onRemote) out.push(remote('☁'))
    } else if (r.kind === 'remote') out.push(remote(`☁ ${r.name}`))
    else if (r.kind === 'tag') out.push({ text: `◆ ${r.name}`, fill: 'none', color: COLORS.both, stroke: COLORS.both })
  }
  return out
}

/** SVG の部品と、それが縦方向に占める範囲（px） */
type Part = { from: number; to: number; svg: string }

/** 地図全体を部品の一覧にする */
function draw(o: GraphOptions): { parts: Part[]; width: number; height: number } {
  const { commits, changes } = o
  const now = o.now ?? Date.now()
  const lay = layout(commits)
  const top = changes > 0 ? 1 : 0
  const rows = commits.length + top
  const height = Math.max(ROW, rows * ROW)
  const width = Math.max(360, Math.round(o.width))
  const graphW = PAD + lay.lanes * LANE
  const textX = graphW + 6
  const x = (lane: number) => PAD + lane * LANE
  const y = (row: number) => (row + top) * ROW + ROW / 2
  // 図そのものに背景を持たせ、画面のテーマに関係なく文字が読めるようにする
  const parts: Part[] = []
  const add = (from: number, to: number, svg: string) => parts.push({ from, to, svg })
  add(0, height, `<rect class="card" x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10"/>`)

  const places = commits.map(c => placeOf(c.hash, o.localOnly, o.remoteOnly))

  // 線（色と点線は、線の上側のコミットがある場所に合わせる）
  for (const e of lay.edges) {
    const x1 = x(e.fromCol)
    const y1 = y(e.fromRow)
    const xl = x(e.lane)
    const x2 = x(e.toCol)
    const y2 = e.toRow >= commits.length ? height + 2 : y(e.toRow)
    let d = `M${x1} ${y1}`
    if (e.toRow - e.fromRow <= 1 && e.toRow < commits.length) {
      d += x1 === x2 ? `L${x2} ${y2}` : `C${x1} ${y1 + ROW * 0.6} ${x2} ${y2 - ROW * 0.6} ${x2} ${y2}`
    } else {
      let cy = y1
      if (xl !== x1) {
        d += `C${x1} ${y1 + ROW * 0.6} ${xl} ${y1 + ROW * 0.4} ${xl} ${y1 + ROW}`
        cy = y1 + ROW
      }
      const end = xl !== x2 ? y2 - ROW : y2
      if (end > cy) d += `L${xl} ${end}`
      if (xl !== x2) d += `C${xl} ${y2 - ROW * 0.4} ${x2} ${y2 - ROW * 0.6} ${x2} ${y2}`
    }
    add(y1, y2, `<path d="${d}" fill="none" stroke="${COLORS[places[e.fromRow]!]}" stroke-width="2.5" stroke-linecap="round"${places[e.fromRow] === 'local' ? ' stroke-dasharray="5 4"' : ''}/>`)
  }

  // 未コミットの変更（一番上の点線）
  const head = commits.findIndex(c => c.refs.some(r => (r.kind === 'branch' && r.isHead) || r.kind === 'detached'))
  if (top) {
    const col = head >= 0 ? lay.cols[head]! : 0
    const hx = x(col)
    const hy = head >= 0 ? y(head) : height
    add(0, hy, `<path d="M${hx} ${ROW / 2}L${hx} ${hy}" class="wip" stroke-width="2" stroke-dasharray="3 4" fill="none"/>`)
    add(0, ROW, `<circle cx="${hx}" cy="${ROW / 2}" r="6" class="hole wip" stroke-width="2" stroke-dasharray="3 2"/>`)
    const label = `未コミットの変更（${changes}件）`
    add(0, ROW, `<text x="${textX}" y="${ROW / 2 - 3}" class="t" font-size="14" font-weight="600">${xml(label)}</text>`)
    add(0, ROW, `<text x="${textX}" y="${ROW / 2 + 14}" class="m" font-size="12">${xml('ファイルは保存済みですが、まだコミットしていません')}</text>`)
  }

  // 点と文字
  commits.forEach((c, i) => {
    const col = lay.cols[i]!
    const color = COLORS[places[i]!]
    const cx = x(col)
    const cy = y(i)
    const isMerge = c.parents.length > 1
    const isHead = i === head
    // この記録の点と文字は、自分の行の中に収まる
    const put = (svg: string) => add((i + top) * ROW, (i + top + 1) * ROW, svg)
    if (isHead) put(`<circle cx="${cx}" cy="${cy}" r="10" fill="none" stroke="${COLORS.here}" stroke-width="3"/>`)
    put(
      isMerge
        ? `<circle cx="${cx}" cy="${cy}" r="5" class="hole" stroke="${color}" stroke-width="2.5"/>`
        : `<circle cx="${cx}" cy="${cy}" r="${isHead ? 6.5 : 5.5}" fill="${color}" class="ring" stroke-width="2"/>`,
    )

    // 目印（ブランチ名・タグ）
    let px = textX
    const pillY = cy - 19
    for (const p of pillsOf(c)) {
      const label = clipText(p.text, 11, 160)
      const w = textWidth(label, 11) + 12
      if (px + w > width - 80) break
      put(
        `<rect x="${px}" y="${pillY}" width="${w}" height="17" rx="8.5" fill="${p.fill}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="1.2"` : ''}/>`,
      )
      put(`<text x="${px + 6}" y="${pillY + 12.5}" font-size="11" font-weight="600" ${p.cls ? `class="${p.cls}"` : `fill="${p.color}"`}>${xml(label)}</text>`)
      px += w + 4
    }
    const subject = clipText(c.subject || '（メッセージなし）', 14, width - px - 10)
    put(
      `<text x="${px}" y="${cy - 5}" class="t" font-size="14"${isMerge ? ' opacity=".7"' : ''}>${xml(subject)}</text>`,
    )
    const id = o.linked?.has(c.hash) ? '' : ` ・ ${c.hash.slice(0, 7)}`
    const meta = `${isMerge ? 'マージ ・ ' : ''}${c.author} ・ ${relativeTime(c.time, now)}${id}`
    put(`<text x="${textX}" y="${cy + 13}" class="m" font-size="12">${xml(clipText(meta, 12, width - textX - 10))}</text>`)
  })

  // ホバーの色とツールチップ。文字や点の上でも出るように、一番手前に重ねる
  commits.forEach((c, i) => {
    const message = c.body ? `${c.subject}\n\n${c.body}` : c.subject
    const tip = `${clipTip(message)}\n\n${c.author} ・ ${fullDate(c.time)}\nコミット ID: ${c.hash.slice(0, 7)}`
    add(
      (i + top) * ROW,
      (i + top + 1) * ROW,
      `<g class="row"><title>${xml(tip)}</title><rect class="bg" x="0" y="${(i + top) * ROW}" width="${width}" height="${ROW}" rx="6"/></g>`,
    )
  })

  return { parts, width, height }
}

/** 地図の縦の一部（from から height px ぶん）を 1 枚の SVG にする */
function toSvg(parts: Part[], width: number, from: number, height: number): string {
  const inside = parts.filter(p => p.to >= from && p.from <= from + height)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 ${from} ${width} ${height}" font-family="${FONT}">` +
    `<style>${STYLE}</style>${inside.map(p => p.svg).join('')}</svg>`
  )
}

/** 地図全体を 1 枚の SVG にする */
export function graphSvg(o: GraphOptions): { svg: string; height: number } {
  const { parts, width, height } = draw(o)
  return { svg: toSvg(parts, width, 0, height), height }
}

/** 1 枚の画像にまとめる行数。画面側には画像の高さ（4096px）と長さ（SVG_LIMIT）の上限がある */
export const CHUNK_ROWS = 20

/** 1 行の高さ（px） */
export const ROW_HEIGHT = ROW

/**
 * 地図を上から順に何枚かの SVG に分ける。すき間なく縦に並べると 1 枚の図になる。
 * rows を 1 にすると、行の横にリンクを置けるように 1 行ずつに分かれる
 */
export function graphChunks(o: GraphOptions, rows = CHUNK_ROWS): { svg: string; width: number; height: number }[] {
  const { parts, width, height } = draw(o)
  const step = rows * ROW
  return Array.from({ length: Math.ceil(height / step) }, (_, i) => {
    const h = Math.min(step, height - i * step)
    return { svg: toSvg(parts, width, i * step, h), width, height: h }
  })
}
