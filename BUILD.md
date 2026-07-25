# ビルド手順

`kazewatari.tsx` を編集したあと、公開用の `bundle.js` を作り直す方法。

## 構成

| ファイル | 役割 |
|---|---|
| `kazewatari.tsx` | ゲーム本体のソース。**編集するのはここだけ** |
| `entry.jsx` | 描画の起点。ソースを読み込んでDOMに差し込むだけ。基本触らない |
| `index.html` | 公開用の入れ物。ReactをCDNから読む定義が入っている。基本触らない |
| `bundle.js` | ビルド成果物。**手で編集しない。毎回作り直す** |

## 手順

1. `kazewatari.tsx` を編集する
2. `kazewatari.tsx` を `kazewatari.jsx` という名前でコピーする（entry.jsx がこの名前で参照しているため）
3. 以下のコマンドを実行する

```
npx esbuild entry.jsx --bundle --format=iife --minify --outfile=bundle.js
```

4. できた `bundle.js` をリポジトリに上書きアップロードする

`index.html` は変更していなければ上げ直す必要はない。

## 補足

- Reactは外部CDNに依存せず、`bundle.js` の中に丸ごと含めている（`--external` 指定なし）。ネット接続がなくても `index.html` を開くだけで動く
- そのぶんファイルサイズは大きくなる（React込みでおよそ350KB）。CDN読み込み方式に戻したい場合は `--external:react --external:react-dom/client --format=esm` を使い、`index.html` に importmap を追加する必要がある（過去の版を参照）
- 外部の画像・音声ファイルへの依存はゼロ。アイコンはbase64で埋め込み済み、BGMはWeb Audio APIによる直接合成
