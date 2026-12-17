# プラグインの追加・更新のしかた

このリポジトリは、リベハブの Claude Code プラグインをまとめて配布する「マーケットプレイス」です。
プラグインは `plugins/<名前>/` に 1 つずつ置き、`.claude-plugin/marketplace.json` に登録します。

## 方針

- **日本語**で表示・説明する
- **非エンジニア向け**：専門用語には言い換えか説明を添える（例：コミット →「記録（コミット）」）
- 危ない操作はプラグイン自身ではしない。必要なら `$.prompt.fill` で **Claude への依頼文を入力欄に入れる**だけにして、実行は Claude と本人に任せる
- **Claude Desktop アプリでの見た目を優先**する。ターミナルでも壊れないよう、`e.surface === 'terminal'` のときの代わりの表示を用意する
- プラグイン名は `libehub-` で始める（他の人のプラグインと名前がぶつからないように）

## 新しいプラグインを追加する

1. `plugins/libehub-<名前>/` を作り、少なくとも次のファイルを置く

   ```
   .claude-plugin/plugin.json   { "name": "libehub-<名前>", "version": "0.1.0", "description": "…" }
   hooks/hooks.json             { "modules": ["./register.tsx"] }   （mod の場合）
   hooks/register.tsx
   README.md
   ```

   スキルだけのプラグインなら `skills/<スキル名>/SKILL.md` を置きます。

2. `.claude-plugin/marketplace.json` の `plugins` に追記する

   ```json
   {
     "name": "libehub-<名前>",
     "source": "./plugins/libehub-<名前>",
     "description": "…"
   }
   ```

3. ルートの `README.md` の「プラグイン一覧」に 1 行足す

4. 確認する

   ```sh
   claude plugin validate plugins/libehub-<名前>
   claude plugin test plugins/libehub-<名前>        # テストがある場合
   claude plugin validate .                          # マーケットプレイス全体
   ```

## 更新を配布する

- 中身を変えたら、そのプラグインの `plugin.json` の `version` を上げる（例：0.1.0 → 0.1.1）
- 使う人は `/plugin marketplace update libehub-cc-plugin` で最新版を受け取れます
