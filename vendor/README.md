Third-party files used for offline (Whisper) mode, copied unmodified from npm:

| File | Package | License |
|---|---|---|
| transformers.min.js | @huggingface/transformers 4.2.0 | Apache-2.0 (LICENSE-transformers.js.txt) |
| ort-wasm-simd-threaded.asyncify.mjs / .wasm | onnxruntime-web 1.26.0-dev.20260416 | MIT (LICENSE-onnxruntime.txt) |

Whisper model weights are not bundled; they are downloaded from huggingface.co on first use
(onnx-community/whisper-*) and cached by the browser. Whisper is MIT-licensed by OpenAI.
