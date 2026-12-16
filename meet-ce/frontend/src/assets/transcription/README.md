# Live captions assets

Small model assets of [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano), used by
the live captions worker (`domains/meeting/live-transcription/`). The model weights themselves are not here: they are
served by the deployment at `/meet-models/cohere-transcribe-2-nano-onnx-q4/` (see comeet's `deploy/sync-asr-model.sh`).

- `tokenizer.json`: the model's vocabulary, its special tokens and the ids of the prompt tokens, for decoding, and
  its BPE `merges` (pairs of token ids in trained order), for encoding the conversation the tuned model reads as
  context.
- `mel_filters.bin`: the 128 x 257 Slaney mel filter bank of the model's feature extractor, float32 little-endian.

Both come from [rjwittams/earshot](https://github.com/rjwittams/earshot) (`app/assets/`, commit
`1fae56383b5d5eb9ac553cd78278004aaefd6445`), which exports them from the model's `tokenizer.json` and feature
extractor with `scripts/export_assets.py`; comeet added `merges` to `tokenizer.json` from the same model file. Earshot and the model are licensed under the Apache License 2.0 (the
license of this repository, see `LICENSE` at its root); Copyright the earshot authors and Cohere.

comeet's worker transcribes speech without live captions with the same model and carries copies of both files
(`src/comeet/asr_assets/` in keeunit/comeet): change them there too.
