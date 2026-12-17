# リベハブ Claude Code プラグイン集

リベハブが配布する [Claude Code](https://claude.com/claude-code) 用のプラグイン集です。
**日本語で、エンジニアでなくても使いやすいこと**を大切にしています。

## プラグイン一覧

| プラグイン | 内容 |
|---|---|
| [**libehub-git-map**](plugins/libehub-git-map/)（Git の歴史マップ） | Git の記録を、線でつないだ地図として会話の横に表示します。見るだけで、Git の中身は変えません |

<p align="center">
  <img src="plugins/libehub-git-map/assets/preview.svg" alt="Git の歴史マップの表示例" width="640">
</p>

## インストール

### Claude Desktop アプリの場合（おすすめ）

1. 入力欄の横にある **＋** を押し、**Plugins**（プラグイン）を開きます
2. **Add marketplace**（マーケットプレイスを追加）を選び、次を入力します

   ```
   toiee-kameda/libehub-cc-plugin
   ```

3. 一覧から使いたいプラグインを選んで **Add plugin**（追加）を押します

### ターミナル版の Claude Code の場合

```
/plugin install libehub-git-map --marketplace toiee-kameda/libehub-cc-plugin
```

`Add marketplace?` と聞かれたら `y`、続けてインストール先を Enter で選びます。

### 更新・削除

```
/plugin marketplace update libehub-cc-plugin
/plugin uninstall libehub-git-map
```

## このリポジトリの構成

```
.claude-plugin/marketplace.json   … 配布するプラグインの一覧（マーケットプレイス）
plugins/
  libehub-git-map/                … 1 つのプラグイン（この単位で追加していく）
    .claude-plugin/plugin.json    … プラグインの名前・説明・バージョン
    hooks/                        … 中身のコード
    types/                        … 型の定義
    README.md                     … そのプラグインの説明
```

新しいプラグインを追加する手順は [CONTRIBUTING.md](CONTRIBUTING.md) を見てください。

## ライセンス

[MIT](LICENSE)
