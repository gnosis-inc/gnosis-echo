# ファイルの文字の取り出し（file-text）のテスト用ファイル

中身はどれも「月次報告 / 渋谷店 1200」程度の短い文。作り方:

| ファイル | 作り方 |
|---|---|
| sample.xls | Python の xlwt（シート「売上」に文字・数・日付・小数、シート「メモ」） |
| sample.doc / sample.odt / sample.rtf | macOS の `textutil -convert doc|odt|rtf` に HTML（見出し・段落・表）を渡す |
| sample.ods / sample.odp | Python の odfpy |
| sample.ppt | Apache POI のテスト用データ `test-data/slideshow/with_textbox.ppt`（Apache License 2.0）。PowerPoint 97-2003 形式を手元で作る手段が無いため借りている |
