# Miles

Intelligence behind every milestone. Concept for the Asia Frontier AI CoE Hack to Build Wave II, by the JLKE Shellsoft Team. All data is synthetic.

Start with [MILES_HANDOFF.md](MILES_HANDOFF.md).

| Path | What |
| --- | --- |
| `video-project/` | explainroo source for the concept video (script, scenes, theme) |
| `diagram/diagram_miles.html` | Source of the architecture diagram |
| `Miles_Blueprint_Form.md` | Paste-ready text for the Architecture Blueprint step |

Binaries (brief PDF and DOCX, rendered diagram PNG, video, captions) stay in the handoff pack, not in this repo.

## Re-render the video

From `video-project/`:

```bash
export NODE_USE_ENV_PROXY=1   # needed behind the Claude Code cloud proxy
npx --yes explainroo@0.6.2 doctor --fetch
npx --yes explainroo@0.6.2 voice
npx --yes explainroo@0.6.2 check
npx --yes explainroo@0.6.2 render
```

The voice and music models come from Hugging Face (`huggingface.co`, `cas-bridge.xethub.hf.co`, `cdn-lfs.hf.co`, `cdn-lfs-us-1.hf.co`, `us.aws.cdn.hf.co`).

## Render the diagram

Open `diagram/diagram_miles.html` in Playwright's Chromium at a 1600×1000 viewport with `deviceScaleFactor: 2` and take a screenshot.
