---
title: AI Category/JAR Suggestion
date: 2026-12-14
---

# AI Category/JAR Suggestion

## Context

The Telegram input flow needed a typed name plus two inline pickers and a confirm tap per transaction. Bank transfer content is meaningless ("... chuyen khoan"), so the typed name stays; the pickers were the waste.

## What Happened

- Added `src/ai-classifier.ts`: Workers AI suggests one Category and one JAR from the typed name and the bank notification text.
- After the name, the bot sends one suggestion message with `✅ Lưu` (existing confirm) and `✏️ Sửa` (back to the manual picker, suggestion message deleted).
- Added the `[ai]` binding and the `AI_CLASSIFIER_MODEL` var (default `@cf/cloudflare/clef`).
- Set `remoteBindings: false` in `vitest.config.mts`: the `[ai]` binding otherwise starts a remote proxy that needs `wrangler login`.

## Decisions

- Clef is a decision model (`state` + typed `choice` questions), not chat. Two adapters are selected by model id, so switching to `clef-flash` or any chat model is a one-line var change.
- Options are sent as `o0..oN` keys and mapped back, so the model cannot write an id that is not in Notion.
- Every failure (no binding, 8s timeout, 429 quota, 403 plan, unknown pick, JAR lookup error) falls back to the manual picker.

## Verification

- `npx tsc --noEmit`
- `npx vitest run` (`139/139`, was `122`)

## Next

- After deploy, check the logs of the first real transactions for `AI classification failed` / `returned unknown options` (Clef plan availability is unverified) and the logged confidence values.
- If Notion JAR names are not the standard NEC/FFA/LTSS/EDU/PLAY/GIVE, JAR accuracy may drop; consider describing them in Notion.
