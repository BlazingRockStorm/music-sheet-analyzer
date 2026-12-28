# Music Sheet Analyzer

A local, Moises-style tool: upload a song, split it into instrument stems, and turn each stem into sheet music.

- **Stem separation:** vocals, guitar, piano, bass, drums, other ([HT-Demucs 6-stem](https://huggingface.co/StemSplitio/htdemucs-6s-onnx), ONNX, MIT)
- **Transcription:** polyphonic notes via Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch-ts); drums via onset detection plus a small hit classifier (kick, snare, hi-hat, 3 toms, ride, crash), written the way a printed bandscore does (beamed, hands stems up, feet stems down, crash as an open diamond)
- **Analysis:** tempo, downbeat and key detection
- **Output:** MusicXML and MIDI per instrument plus a full score, rendered in the browser with [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/)
- **Player:** stem mixer with mute / solo / volume, waveforms, and a cursor that follows playback on the sheet
- **Mixdowns:** download what you currently hear as one MP3 (mute the vocals for an instrumental, solo bass + drums for
  a rhythm-section track); mixes are cached on the server for 3 hours
<!-- CHAT OFF
- **AI instructions:** on the New song screen, chat with an assistant (Claude) to describe the band (e.g. lead + rhythm
  guitar, bass, drums), tempo, key, which instruments get sheets, or simpler rhythms, or set the plan by hand.
  **Edit instructions** re-runs an existing song with a new plan.
-->
- **Processing plan (optional):** set instruments, drum kit, tempo, key or rhythm detail by hand before starting; **Reprocess**
  runs an existing song again

Everything runs on your machine. It is TypeScript end to end: Node (Fastify) API + React (Vite) UI.

## Requirements

- Node.js 22+
- ffmpeg on `PATH` (`brew install ffmpeg`)
- ~2 GB free RAM while a song is processing
<!-- CHAT OFF
- Optional: an [Anthropic API key](https://console.anthropic.com/) for the AI assistant
-->

## Getting started

```sh
npm install
npm run setup   # downloads the separation model (~258 MB) into models/
npm run dev     # API on :5174, UI on http://localhost:5173
```

<!-- CHAT OFF
To enable the AI assistant, copy `.env.example` to `.env`, set `ANTHROPIC_API_KEY`, and restart `npm run dev`.
Without a key the chat is disabled and songs are processed with automatic settings.
-->

Production-style (single port, serves the built UI):

```sh
npm run build
npm start       # http://127.0.0.1:5174
```

## Docker

Needs Docker only, no Node.js or ffmpeg. Songs, scores and models stay in this folder and are mounted, never built into the
image.

```sh
docker compose run --rm tools npm run download-model   # first time only: models/ (~258 MB)
docker compose up -d --build                           # http://127.0.0.1:5174
docker compose logs -f app
docker compose down                                    # stops it; data/ stays
```

Stop `npm run dev` or `npm start` first: both use port 5174 and the same `data/`. After training or a change in
`server/src`, run `docker compose restart app`; after a change in `web/` or the dependencies, `docker compose up -d --build`.

Training and scripts run in a container of their own, which is gone when the command ends:

```sh
docker compose run --rm tools                                          # unit tests
docker compose run --rm tools npx tsx scripts/note-train.ts build bass  # one at a time
docker compose run --rm tools npx tsx scripts/drum-train.ts build
```

Drum training also needs the Drummer loops, which Docker cannot read from `/Library`. Copy them once:
`cp -R "/Library/Audio/Apple Loops/Apple/13 Drummer" data/drummer-loops`

Training the guitars needs about 5 GB with six songs and grows by some 0.4 GB per song; Docker Desktop must be allowed more
than that (Settings > Resources). Do not process a song in the app meanwhile.

Memory and CPU are capped: a container that needs more is stopped, the computer is not slowed down. Change the caps with
`APP_MEMORY`, `APP_CPUS`, `TOOLS_MEMORY` and `TOOLS_CPUS` in `.env` (defaults in `compose.yaml`).

## How it works

```
upload ─► ffmpeg decode (44.1 kHz stereo)
       ─► HT-Demucs: 7.8 s chunks, 25% overlap-add ─► 6 stems (MP3 + waveform peaks)
       ─► per active stem, 22.05 kHz mono:
            pitched ─► Basic Pitch ─► note events
            drums   ─► onsets ─► classifier ─► kick / snare / hi-hat / toms / ride / crash
       ─► tempo + downbeat (onset autocorrelation), key (Krumhansl–Schmuckler)
       ─► quantize to a 16th grid ─► MusicXML + MIDI
```

<!-- CHAT OFF
**Instructions → plan.** Each chat message goes to Claude Opus 5 with the current plan; it answers with a
short reply and an updated plan (structured output): instruments to transcribe, tempo, key, and rhythm detail
(sixteenth, eighth or triplet grid). It only sets values you actually state and says so when a request isn't supported
(e.g. 3/4 time, tabs, lyrics). A stated tempo skips tempo detection but still finds the downbeat.
-->

**Band lineup.** The separation model only knows six stems, so a described lineup is mapped onto them: without a
singer the "vocals" stem becomes the lead instrument (that is where a guitar melody usually lands), rhythm/generic
guitar takes the guitar stem, stems nobody claims (e.g. piano bleed) are folded into the rhythm part, and lead and
rhythm guitar share the guitar stem when there is also a singer. Then the guitar stem is split by stereo position
(band mixes usually put the lead in the centre and double-tracked rhythm guitars left and right), each half is
transcribed on its own, and the halves are swapped if the centre turns out to be the one playing chords. Guitars
mixed to the same place can't be separated this way: when one half comes out nearly empty, both parts use the whole stem.

**Drums.** Every drum onset is described by its per-band attack and decay and classified by a small neural
network (multi-label, so kick + hi-hat on the same beat both count). Toms are one class and are split into high / mid /
floor by pitch within the song. The network is trained by `scripts/drum-train.ts` on real acoustic drum recordings with
ground truth: the "Drummer" Apple Loops that ship with GarageBand/Logic embed the performance as MIDI. Scored on drummers
held out from training (F1): kick 0.80, snare 0.70, hi-hat 0.54, ride 0.36, toms 0.27. Retraining needs those loops installed (`/Library/Audio/Apple Loops/Apple/13 Drummer`).

Telling the app the **drum kit** (which toms, which cymbals) helps: toms are then clustered into exactly that many drums
by pitch (correct drum 29% → 43–47% on the loops), and hi-hat/ride detections become the cymbal the drummer has
(F1 hi-hat 0.52 → 0.56, ride 0.33 → 0.39).

**Accuracy estimate.** Every processed song gets an estimated accuracy, overall and per instrument (F1: wrong and missed
notes both count; right pitch, start within 50 ms). It turns the models' certainty into the share of notes that are
right, as counted on music with a known score that the models were not trained on. Check on the drums of three songs, each
unknown to the model: estimated 59%, real 67%. The pitched parts are calibrated on the same three songs, one left out at a
time; for a single song their estimate can be off by 30 points or more; parts without a trained model (piano, other) get none. Sheets copied from a bandscore show 100%. Renew with
`note-train.ts calibrate <part>` and `drum-train.ts calibrate` (`build` does it too).

**Tempo.** Onset autocorrelation picks the beat period, refined against the whole song's beat grid. Slow songs with
steady eighth notes often autocorrelate at double tempo, so the half tempo is checked: with beats anchored on the kick,
a real backbeat snare between them keeps the fast tempo, while quieter in-between hits (hi-hats) mean the slow one.

**Guitars.** Distorted guitars ring strong harmonics that pitch detection reports as extra high notes, so guitar
parts are capped at 1400 Hz and notes that start together with a louder note exactly an overtone interval below
(octave + fifth, two octaves, …) are dropped. Played octaves are kept.

Stems quieter than −24 dB relative to the mix are treated as absent and get no sheet.
Raw notes are kept in `analysis.json`, so **Tempo & key** in the UI regenerates sheets instantly
(useful when the tempo is detected at half/double speed or bar lines are offset).

On an Apple M4, a 4:21 song takes ~110 s and an 8-minute song ~250 s. Separation dominates; CoreML
cannot compile this model, so it runs on the CPU.

## Project layout

```
server/src/
  index.ts        HTTP API (upload, jobs, rescore, file serving)
  jobs.ts         job store + sequential processing queue (data/jobs/<id>/)
  pipeline.ts     end-to-end processing, sheet (re)generation
  plan.ts         processing plan schema (shared by upload and pipeline)
  lineup.ts       maps a described band lineup onto the six separation stems
  stereo.ts       splits a stem into centre and sides (lead vs rhythm guitar)
  assistant.ts    chat instructions (switched off, all commented out)
  separate.ts     HT-Demucs ONNX inference with overlap-add
  transcribe.ts   Basic Pitch inference + windowed note decoding
  drums.ts        drum onsets, hit classifier inference, tom pitch split (model: drum-model.json)
  analysis.ts     tempo / downbeat / key detection
  score.ts        quantization and MusicXML writer
  midi.ts         MIDI writer
  parts.ts        instrument definitions (clefs, ranges, MIDI programs)
server/scripts/
  download-model.ts   fetch the separation model
  drum-train.ts       train/evaluate the drum classifier on GarageBand/Logic Drummer loops
  note-train.ts       train/evaluate the note models (vocals, guitars, bass) on songs in training_data
  retranscribe.ts     transcribe a song of the app again with the current models (keeps a backup)
web/src/
  App.tsx, components/   UI (sidebar, new song, progress, mixer, sheet viewer)
  useMixer.ts            synced multi-stem playback
```

```sh
npm test -w server   # quantization, notation, tempo and key unit tests
npm run typecheck
```

## Limitations

- Transcriptions of full mixes are a starting point, not finished notation: expect octave errors,
  extra notes from bleed between stems, and simplified rhythms. Open the MusicXML in MuseScore to edit it.
- Assumes 4/4 and a steady tempo; no triplets, tuplets or tempo changes. Automatic tempo can still land on double or
  half the real value; set the tempo in the plan or use ½× / 2× under **Tempo & key**.
- Drum transcription covers kick, snare, hi-hat, toms, ride and crash, but only kick and snare are dependable; hi-hat vs
  ride and the tom split are often wrong, crashes are frequently missed, and pedal hi-hat, open hi-hat and ghost-note
  detail aren't written.
- Rendering the full score of a long song takes several seconds in the browser.
- Songs are limited to 10 minutes and 300 MB; one song is processed at a time.
