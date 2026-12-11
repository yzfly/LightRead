#!/bin/bash
# Synthesizes the evaluation set with one engine build and one configuration, in slices of at most 7 minutes under
# the machine's heavy-work lock, then transcribes it. Resumable: finished wavs are skipped.
# usage: run.sh <run name> [voices="female male"] [seeds="7"] [filter regex on ids] [text field: text|norm]
#   env: QTTS_BIN (dir with qtts-eval + libqtts.so, default b-host/bin), VOICES (dir with <voice>.wav, default voices/base),
#        VOICE_EXT (wav = clone a recording, f32 = raw speaker vector; default wav), LANG_OVERRIDE (e.g. beijing_dialect for zh items),
#        THREADS (default 4, what the app uses on a 4-core laptop / phone), STREAMS (4), any QTTS_* experiment knob
set -e
R=${QTTS_QUALITY_ROOT:-$HOME/tokenssh-build/runs/qtts-quality}
M=${QTTS_MODELS:-$HOME/tokenssh-build/runs/qwen-tts-opt/models}
RUN=$R/out/$1; VOICE_LIST=${2:-female male}; SEEDS=${3:-7}; FILTER=${4:-.}; FIELD=${5:-text}
BIN=${QTTS_BIN:-$R/b-host/bin}; VOICES=${VOICES:-$R/voices/base}
export PYTHONPATH=$R/pylib
mkdir -p $RUN
python3 - "$R/eval/${EVALSET:-evalset.json}" "$VOICES" "$VOICE_LIST" "$SEEDS" "$FILTER" "$FIELD" "${VOICE_EXT:-wav}" "${LANG_OVERRIDE:-}" > $RUN/list.tsv <<'EOF'
import json, re, sys
items, voices, vlist, seeds, flt, field = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3].split(), sys.argv[4].split(), sys.argv[5], sys.argv[6]
ext, zh_lang = sys.argv[7], sys.argv[8]
for v in vlist:
    for s in seeds:
        for it in items:
            if not re.search(flt, it["id"]): continue
            text = it.get(field) or it["text"]
            name = f'{it["id"]}__{v}' + (f"__s{s}" if len(seeds) > 1 else "")
            print("\t".join([name, f"{voices}/{v}.{ext}", zh_lang if zh_lang and it["lang"] == "zh" else it["lang"], s, text.replace("\n", "\\n")]))
EOF
env | grep '^QTTS_' | sort > $RUN/knobs.txt || true
while :; do
  QTTS_TRACE=$RUN/trace.jsonl QTTS_EVAL_BUDGET_S=400 flock -o /tmp/heavy.lock nice -n 10 \
    $BIN/qtts-eval $M/${TALKER:-talker-0.6b-q4km.gguf} $M/${MMPROJ:-mmproj-0.6b-q8.gguf} $RUN/list.tsv $RUN ${STREAMS:-4} ${THREADS:-4} >> $RUN/timing.tsv 2> $RUN/eval.err
  grep -q '^LEFT 0' $RUN/eval.err && break
  grep -q '^LEFT' $RUN/eval.err || { tail -5 $RUN/eval.err; exit 1; }
done
while :; do
  out=$(flock -o /tmp/heavy.lock nice -n 10 python3 $R/eval/measure.py $R/eval/${EVALSET:-evalset.json} $RUN --asr-only --budget-s 400 2>&1 | tail -1)
  case "$out" in LEFT*) ;; *) break ;; esac
done
python3 $R/eval/measure.py $R/eval/${EVALSET:-evalset.json} $RUN 2>&1 | tail -2
echo "DONE $1"
