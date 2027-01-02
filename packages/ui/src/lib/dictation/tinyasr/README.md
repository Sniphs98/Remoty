# tinyasr (vendored)

`tinyasr.wasm` and `tinyasr-relaxed.wasm` are the single-threaded WebAssembly builds of
[tinyasr](https://github.com/dkaraush/tinyasr) (Telegram's streaming speech recognition), copied unchanged from
`web/` at commit `82df8aaa266baacd80f54f80459028dd24e55b31`, under the Apache License 2.0 (`LICENSE`).
The speech models are not shipped: they download from
[huggingface.co/TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) on first use.

To update, copy both files from a newer checkout (`web/build.sh` builds them). The worker picks models by the
version the WebAssembly reports (`tinyasr_version()`), following the rule in tinyasr's INTEGRATION.md.
