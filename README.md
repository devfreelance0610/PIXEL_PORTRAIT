# Living ASCII Portrait

An interactive portrait made of characters, pixels or halftone dots. It decodes itself into view, shimmers while idle, and reacts to your cursor. Pure HTML, CSS and JavaScript, with no dependencies and no build step.

## Features

- **Decode-in intro**: scrambled glyphs resolve into the face from the top down
- **Three styles**: `ascii`, `pixel` and `dots` (halftone)
- **Live controls**: detail, contrast, edges, "alive" shimmer, ink colour, invert
- **Interaction**: move to push the characters away, click for a shockwave, scroll or pinch to zoom, drag to pan, double-click to zoom in and out
- **Save PNG** of the current frame
- Works on desktop and mobile

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Replay intro |
| `M` | Cycle style |
| `I` | Invert |
| `+` / `-` | Zoom |
| `0` | Reset view |
| `S` | Save PNG |
| `C` | Show / hide controls |

## Run locally

Open `index.html` in a browser. The portrait is embedded in `js/portrait-data.js`, so it works straight from disk.

## Deploy on GitHub Pages

1. Create a new repository and upload everything in this folder (keep the folder structure).
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, then **Save**.
4. After a minute your site is live at `https://<your-username>.github.io/<repo-name>/`.

## Use a different photo

Replace `assets/portrait.jpg`, then regenerate the embedded copy:

```bash
python3 - <<'PY'
import base64
b = base64.b64encode(open('assets/portrait.jpg','rb').read()).decode()
open('js/portrait-data.js','w').write("window.PORTRAIT_DATA = 'data:image/jpeg;base64,%s';\n" % b)
PY
```

Alternatively, delete `js/portrait-data.js` and its `<script>` tag in `index.html`. The page then loads `assets/portrait.jpg` directly, which needs a web server (GitHub Pages is fine).
Photos with a bright subject on a darker background work best.

## Structure

```
index.html
css/style.css
js/main.js            rendering engine
js/portrait-data.js   embedded photo
assets/portrait.jpg   original photo
.nojekyll
```

> Note: a public repository makes the photo public too.
