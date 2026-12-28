# Training data

Mỗi bài cần đủ bốn thứ: tên bài hát, tên nghệ sĩ, ảnh music tab/bandscore và file nhạc mp3.

Mỗi bài hát là một thư mục, đặt tên theo `nghe-si--ten-bai` để không trùng khi nhiều nghệ sĩ có bài cùng tên.

```
training_data/
  nghe-si--ten-bai/
    info.json         tên bài, nghệ sĩ, các nhãn
    input.mp3         file nhạc của bài
    bandscore/        ảnh music tab/bandscore, mỗi trang một ảnh, đánh số theo thứ tự
      01.jpg
      02.jpg
```

Thêm bài mới:

```sh
cp -R training_data/_template training_data/nghe-si--ten-bai
```

Rồi điền `info.json`, bỏ ảnh vào `bandscore/` và chép file nhạc vào thư mục bài với tên `input.mp3`. Template không kèm file nhạc để source code khỏi nặng.

## info.json

| Trường | Ý nghĩa |
|---|---|
| `title` | Tên bài hát |
| `artist` | Tên nghệ sĩ |
| `recording` | Nhãn 1: `record` (bản thu studio) hoặc `live` (bản live) |
| `verified` | Nhãn 2: `true` khi bài có đủ nhạc và ảnh bandscore, và đã được người kiểm tra. Chỉ bài `true` mới được dùng để train |
| `use` | `train`: model học bài này. `test`: chỉ dùng để chấm điểm, không bao giờ đưa vào train, kể cả khi `verified` là `true` |

## Ảnh music tab/bandscore

- Định dạng `.heic`, `.jpg` hoặc `.png`, đủ mọi trang, tên file xếp theo thứ tự trang (giữ tên `IMG_xxxx` của điện thoại cũng được).
- Chụp thẳng, đủ sáng, thấy rõ từng dòng kẻ và số tab; ảnh scan là tốt nhất.

## File nhạc

Luôn đặt tên là `input.mp3`, đủ cả bài và đúng phiên bản (studio/live) mà bandscore chép lại.

Git bỏ qua mọi thứ ở đây trừ README và `_template`, vì bandscore và nhạc có bản quyền.

## score.txt: bản chép của bandscore

Bản chép tay từ ảnh, là nguồn để sinh nhãn train. Sửa xong thì chạy lại:

```sh
cd server
npx tsx scripts/score-compile.ts ../training_data/nghe-si--ten-bai
```

Script báo lỗi nếu có ô nhịp không đủ độ dài, trải các đoạn D.S./Coda theo thứ tự chơi thật, rồi ghi `labels.json` (nhãn) và `score.mid` (để nghe kiểm tra).

Đơn vị là nốt móc kép: một ô 4/4 dài 16, token không ghi `:` thì dài 2 (móc đơn).

| Cú pháp | Ý nghĩa |
|---|---|
| `[song]` `key:` | Giọng theo hoá biểu in đầu bài, ví dụ `B major` (bỏ trống thì app tự đoán) |
| `[song]` `play:` | Thứ tự chơi các ô, ví dụ `1-62 11-17 63-71` |
| `[song]` `short_bars:` | Những ô 2/4 trong bài 4/4, dài 8 thay vì 16, ví dụ `35 124` |
| `[sections]` | `11: B verse`: đoạn bắt đầu ở ô 11, tên in trong sách, loại đoạn (`intro`, `verse`, `pre-chorus`, `chorus`, `interlude`, `bridge`, `outro`) |
| `[uncertain]` | `phần ô: lý do`, những ô chưa chắc; nốt trong đó mang cờ `uncertain` |
| `11: ...` | Nội dung ô 11 |
| `11@2: ...` | Bản dùng từ lần chơi thứ hai trở đi ("2x" trong sách); `@3`, `@4`... thay tiếp từ lần đó |
| `45-48 = 11-14` | Chép lại các ô khác; `= guitar1:10` chép từ phần khác |
| `A3` (bass) | Dây A, phím 3 |
| `5-3` (guitar) | Dây 5, phím 3; `3-h5` bồi âm, `3-14^2` bend lên 2 nửa cung, `+` thêm quãng tám dưới |
| `F#4` (keyboard, vocal) | Tên nốt |
| `C4,E4:4` | Hợp âm, dài 4 |
| `r`, `x`, `/`, `~` | Lặng, nốt chết, đánh lại hợp âm trước, nối tiếp nốt trước |
| `&` | Hai bè trong cùng một ô |
| `def C5 = 5-3,4-5` | Đặt tên cho thế bấm |
| `K:0,4 S:4,12` (drums) | Vị trí gõ trong ô; `q` = mỗi phách, `e` = mỗi móc đơn, `t12` = chùm ba móc đơn trong phách bắt đầu ở 12, `tt12` = hai chùm ba móc kép |

Ký hiệu trống: `K` kick, `S` snare, `HC` hi-hat đóng, `HO` hi-hat mở, `H` `T` `F` tom cao, giữa, trầm, `HF` hi-hat chân, `C` crash, `CC` crash 2, `SP` splash, `CH` china, `R` ride. Ô trống nghỉ ghi `r`. Ở ô chép lại, `+S:7` thêm và `-HO:14` bớt.

Mục `[drum_marks]` ghi những ký hiệu in trên khuông trống mà vị trí gõ không nói lên được. Độ dài nốt, dấu lặng, vạch nối đuôi, `+`/`o` và dấu nối o→+ được suy ra tự động. Ô in dấu lặp `٪` thì chép đủ nốt (`13 = 12`).

| Dòng | Nghĩa |
|---|---|
| `plain_hats: 7-9` | Hi-hat đóng in `x` trơn, không có `+` |
| `held: 4` | Crash đầu ô nối từ ô trước, không gõ lại |
| `long: 3` | Cymbal ngân dài |
| `one_voice: 12 13` | Tay và chân viết chung một bè, đuôi quay xuống |
| `crescendo: 13@12` | Dấu to dần từ vị trí đó đến hết ô |
| `no_accent: 36 37@0,4` | Crash không có dấu nhấn |
| `flam: 38@12` | Snare có nốt láy |
| `tacet: 11@S7` | Nốt trong ngoặc, "1×tacet" |
| `ghost: 20@7,15` | Nốt snare nhẹ in trong ngoặc, có 2 gạch tremolo |
| `circled_open: 20 21` | Hi-hat mở in bằng dấu x khoanh tròn, không có `o` |
| `plain_open: 25-35` | Hi-hat mở in `x` trơn dưới chữ "H.O", không có `o` |
| `plus: 25@12` | Hi-hat đóng có `+` trong ô toàn `x` trơn |
| `cup: 26-31` | Ride gõ vào chuông (Cup), vẽ hình thoi đặc |
| `grace_open: 33@8` | Nốt láy hi-hat mở ngay trước hi-hat đóng (`o +`) |
| `silent: 76@C12` | Có in nhưng không gõ (Reverse Cym.) |
| `length: 75@8/6` | Nốt in dài quá một phách: vị trí/độ dài |
| `2x: 14` | Ô có bản "2× ( )" |
| `double_bar`, `fermata` | Vạch đôi cuối ô, dấu ngân |

## Mẫu train của một bài

| Vai trò | File |
|---|---|
| Đầu vào | `input.mp3` |
| Bản nhạc gốc để đối chiếu | ảnh trong `bandscore/` |
| Đầu ra chuẩn | `aligned.json`: nốt của từng nhạc cụ theo giây trong audio, chép từ ảnh qua `score.txt` |

Nốt có cờ `uncertain` là chỗ ảnh mờ, nên bỏ qua hoặc giảm trọng số khi train.

## Khớp bản chép với bản thu

Cần `labels.json` (bước trên) và `input.mp3`:

```sh
cd server
npx tsx scripts/score-align.ts ../training_data/nghe-si--ten-bai
```

- `aligned.json`: thời điểm từng phách và từng nốt tính bằng giây, chỉ gồm những chỗ khớp đủ tin cậy. Nếu cả bài thu theo click, `steady` ghi tempo thật và giây bắt đầu ô 1. Bản live không giữ tempo thì script đi theo từng phách của ban nhạc, và ghi `tracked`.
- `check.mp3`: tai trái là bản thu, tai phải là bản chép đặt đúng thời điểm đã khớp. Hai tai lệch nhau là khớp sai.

Lệnh cũng in ra tempo thật, độ lệch tông, đoạn nào của bản thu không có trong sách và ô nào của sách không có trong bản thu.

## Chơi thử bản chép trong app

```sh
cd server
npx tsx scripts/score-to-job.ts ../training_data/nghe-si--ten-bai
```

Lệnh tạo một bài tên `<tên bài> (bandscore)` trong app, có sheet từng phần. Nếu đã khớp với cả bản thu (bước trên), app phát chính bản thu, tách thành từng nhạc cụ; nếu chưa thì phát tiếng tổng hợp. Khởi động lại server để bài hiện ra. Chạy lại lệnh sẽ thay bài cũ.

## Chấm điểm bản app tự nghe

Với bài đã có bandscore và đã khớp với bản thu:

```sh
cd server
npx tsx scripts/score-check.ts ../training_data/nghe-si--ten-bai <job id>
```

Ghi `score.log` vào thư mục bài: điểm từng nhạc cụ, từng đoạn, kiểu lỗi, và từng ô thiếu, sai, thừa nốt nào.

## Train lại

```sh
cd server
npx tsx scripts/note-train.ts build bass          # rồi vocals, rhythm_guitar, lead_guitar
npx tsx scripts/drum-train.ts build
npx tsx scripts/retranscribe.ts <job id>          # nghe lại một bài đã có trong app
```

`not trained on <bài>` là điểm thật trên bài mà model chưa từng học. Đặt `WITHOUT=<thư mục bài>` ở đầu lệnh để bỏ một bài ra, xem bài đó giúp được bao nhiêu.

## Chỉ có tab của vài ô

Với bài đã có trong app, chỉ cần tab của vài ô: chép vào `score.txt` (`play: 7-8 12 20-21` = số ô in trên tab, không cần liền nhau), chạy `score-compile.ts`, rồi trong `server/`:

```
npx tsx scripts/given-bars.ts ../training_data/<bài> <job id> 20=0:54 --swing --short-bar 1:35
npx tsx scripts/retranscribe.ts <job id>
```

`20=0:54` là lúc ô 20 bắt đầu; các ô khác và vạch nhịp cả bài tính theo đó. Phần nào không ghi ở một ô thì giữ nguyên như app nghe được, còn nghỉ thì ghi `r`. `--swing`: móc kép viết thẳng nhưng chơi swing. `--short-bar`: một thời điểm nằm trong ô chỉ dài 2 phách.
