# Dump

These files belong to the app-builder host that this project was assembled in. They are not part of Flying Tomato.

The phone does not import them. The Android entry is `android/web/main.tsx`, which loads `src/components/flyingtomato` and `src/lib/flyingtomato` only.

Left here so nothing is thrown away:

- `scripts/` host checks, preview, and migrations
- `src/lib/auth`, `app-data`, `multiplayer`, `og`, and the preview helpers
- `src/routes` and the host router
- `public/__grok` install assets
