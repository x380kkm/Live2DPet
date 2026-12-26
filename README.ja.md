# AliceVTB

**[English](README.en.md)** | **日本語** | **[中文](README.md)**

AI に、しゃべりながらゲームを遊んでもらえます。AliceVTB はローカルで動く MCP サーバーで、ウェブページとウィンドウを操作する手と、声の出るデスクトップキャラクターを AI に渡します。

[MCP でつなぐ](docs/mcp.ja.md) · [コードを変える](AGENTS.md) · [ダウンロード](https://github.com/x380kkm/Live2DPet/releases/latest)

![イメージ図: 練習ページでプログラムが車を駐車し、横でキャラクターが話している](docs/images/play.png)

これはイメージ図です。実際の様子は動画でどうぞ: [AI が『I'm Not a Robot』の全 48 面を自力でクリア](https://www.bilibili.com/video/BV1dWSLz1ETd/) (声は日本語、字幕は中国語)。

## インストール

64 ビットの Windows 10 か 11 と、[Node.js](https://nodejs.org) 22.13 以上が必要です。

```powershell
git clone https://github.com/x380kkm/Live2DPet.git alicevtb
cd alicevtb
npm ci
npm start
```

初回の起動で Electron (約 150 MB) をダウンロードします。画面の右下にキャラクターが出れば準備完了です。`npm start` はそのターミナルを使い続けるので、ここから先は別のターミナルを開き、同じフォルダーで実行してください。

Claude Code に登録し、新しいセッションを開きます。

```powershell
claude mcp add --scope user alicevtb -- node "$PWD/bin/alice-mcp.cjs"
```

Codex、Claude Desktop、Cursor、VS Code は [MCP でつなぐ](docs/mcp.ja.md#クライアントに登録する) を見てください。`AliceVTB.exe` をダウンロードした場合は[こちら](docs/mcp.ja.md#ビルド済みのプログラムを使う)です。

AI に入れてもらうこともできます。次の文を送ってください。

> https://github.com/x380kkm/Live2DPet/blob/alicevtb/docs/mcp.ja.md のとおりに AliceVTB を入れて、あなた自身につなぎ、始め方を教えて。

## 遊ぶ

ウェブページは `open` で開き、ほかのゲームは自分で起動します。それから番号 (`pid`) を確認します。

```powershell
node bin/alice.cjs open https://neal.fun/not-a-robot/
node bin/alice.cjs windows
```

1 番のウィンドウを 30 分だけ AI に渡します。

```powershell
node bin/alice.cjs play 1 --minutes 30 --scripts --live
```

最後に AI に「alicevtb でこのウィンドウを遊んで」と伝えます。

| コマンド | はたらき |
| --- | --- |
| `--scripts` | AI が小さなプログラムを書いて操作するのを許可する |
| `--live` | 実況として遊ぶ。話が途切れそうになると AI に知らせる |
| `node bin/alice.cjs tell それは押さないで` | AI に話しかける |
| `node bin/alice.cjs stop` | 止める。次に話しかけると再開する |
| `node bin/alice.cjs release` | ウィンドウを取り戻す |

すべてのコマンドは `node bin/alice.cjs help` で確認できます。

## 遊べるもの

| | 見かた | 操作 | できないこと |
| --- | --- | --- | --- |
| ウェブページ | 文字、形、色を直接読む | キーボード、マウス、ドラッグ、タッチ。一秒に何十回も | canvas に描かれた文字は画像でしか見えない |
| Windows のウィンドウ | 画面を取り込み、このパソコンで文字を認識 | 裏で送るので、マウスは取られない | 本物のマウスとキーボードしか受け付けないゲーム。仮名は認識できない |

動画で遊んでいるのはすべてウェブページです。Windows のウィンドウは、Godot 4 の 3D アクションゲームで試しました。ほかのエンジンはまだです。くわしくは [Hands](docs/hands.md) へ。

AI は一回考えるのに数秒から十数秒かかります。向いているのはパズル、経営、ターン制、放置ゲームです。速さが必要なところはプログラムを書かせます。オンライン対戦や、チート対策のあるゲームでは使わないでください。

## 自分用に変える

- 言語: 設定ウィンドウの上部で 日本語、English、中文 を選ぶか、`node bin/alice.cjs language ja` を実行します。AI への説明とルールも一緒に変わります。
- キャラクター: [PNG の立ち絵か Live2D](docs/avatar.md)。名前と人物設定は設定画面で書きます。Live2D はコンポーネントを別途インストールする必要があります。
- 声: [Windows の音声か VOICEVOX](docs/speech.md)。VOICEVOX は日本語だけを話します。
- 遊び方: AI は初めてウィンドウを見るときに[既定のプレイルール](runtime/play/rules.ja.md)を受け取ります。`node bin/alice.cjs rules own` で書き換え用のコピーができ、`rules off` でオフになります。
- コード: 構成と機能の追加方法は [AGENTS.md](AGENTS.md) にあります。

このページと [MCP でつなぐ](docs/mcp.ja.md) 以外のドキュメントは中国語です。

## データ

- MCP にはウィンドウを許可したり時間を延ばしたりする方法がありません。渡すのはコマンドラインを使うあなたです。シェルを使える AI なら同じコマンドを実行できてしまいます。ルールで禁じていますが、止める仕組みはありません。
- 画像と文字は、あなたが選んだウィンドウからだけ取り、AI クライアントを通じて AI の提供元に送られます。AliceVTB は何もアップロードせず、API キーも要りません。
- 設定、表、AI が書いたプログラム、AI 用ブラウザーのログイン状態は `~/.alicevtb` にあります。このフォルダーは人に渡さないでください。

## 旧バージョン

もとの Live2DPet は [main ブランチ](https://github.com/x380kkm/Live2DPet/tree/main)と [legacy1.0](https://github.com/x380kkm/Live2DPet/releases/tag/legacy1.0) にあります。助言をしたり、セーブデータを読んだり、Mod とつながったりする以前のツールは `node launch.js --classic` で動きます。こちらは中国語だけです。[旧ツール](docs/classic.md)を見てください。

## ライセンス

コードは [MIT](LICENSE) です。同梱しているほかのコンポーネントは [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)、キャラクターの設定は [characters](characters/README.md) を見てください。
