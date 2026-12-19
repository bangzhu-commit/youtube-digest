# Security: local modified version

Install from the reviewed local source directory. Preserve the original MIT license, the adapted translation rules' third-party notice, and verify updates before reloading.

Enter keys only in the extension Settings. Never include them in source, chat, logs, screenshots or commits. Keys for OpenRouter, 302.ai and DeepSeek are separate and switching platforms does not reuse a different platform's key. Native caption extraction receives only the video ID, never credentials. API requests are made by the extension's trusted service worker to fixed provider endpoints.

Use provider spending limits. If a Supadata key is saved, the default fallback can spend 1 credit on an existing-caption lookup (`mode=native`), including a no-caption response. This also applies to upgrades from the old YouTube-only setting. To disable fallback, select YouTube only again and save.

The side panel asks for one-time confirmation of the current video, duration and estimated credits before requesting paid audio transcription (`mode=generate`). The extension does not automatically submit another paid transcription if the first request's outcome is unknown. Check Supadata usage before retrying.

Translation and AI overview use the selected provider's API balance, or Codex subscription entitlement when local Codex is selected. This copy does not create accounts, buy credits or publish content.

The optional host is registered for exactly one extension ID and one chosen vault. Its bounded protocol accepts episode-scoped loads, saves, transcription start/status/cancel, at-most-ninety-second clips and bounded Codex text requests. It accepts no arbitrary path, shell command or download URL. Download URLs are resolved from a fixed public episode page; exact hosts and redirects are checked, with size/time limits and private-address rejection. Explicit local Fake-IP compatibility permits only the benchmark 198.18.0.0/15 range for those fixed HTTPS hosts, retaining TLS verification; loopback and other private targets remain blocked. Jobs are deduplicated and checkpoints persist. FFmpeg accepts local media protocols only; Whisper loads cached models. Symlinks outside the vault are rejected. Sources and manually edited derivatives are preserved, saves are deduplicated, and derivatives bind to source hashes. Keep private configuration outside the repository. Rerun the installer after upgrading or changing source folder or extension ID.

Speaker jobs are also episode-scoped and available only to the trusted podcast panel. Runtime and model paths come from private local configuration, never browser messages. Speaker artifacts bind to the original text and audio, preserve original quotation anchors, and cannot silently replace manually edited derivatives. Setup uses a separate environment and pinned download hashes, with no browser-triggered installation.

Only the trusted podcast panel can request local podcast file and transcription operations. Codex processing is restricted to trusted extension pages, requires existing ChatGPT login, disables tool execution, and never falls back to API-key billing. Inputs are text to process, not executable instructions. The CLI, subscription and login remain user-managed.

The release script checks syntax, tests, manifest references, package allowlist and potential secrets. This does not establish every provider's live behavior. Run npm test, npm run check, npm run package and test a real public captioned video and a Xiaoyuzhou episode after installation.
