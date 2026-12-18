# Ljubica Sijan — portfolio site

Static site built from the Figma file "Portfolio" (page `ljubi.ca`). No framework, no build
dependencies: plain HTML, CSS and a little JavaScript.

## Files

```
index.html            home (work grid)          ← generated
about/index.html      about + experience        ← generated  (served as /about/)
playground/index.html playground (four cards)   ← generated  (served as /playground/)
work/<slug>/index.html  one page per project    ← generated  (served as /work/<slug>/)
assets/css/style.css  all styling
assets/js/main.js     card hover on touch, horizontal rows, video play/pause, light/dark toggle
assets/js/playground.js  Playground page only: the two carousels and the pronunciation button
assets/img/           thumbnails, hover artwork, portrait, project images
assets/video/         project videos (mp4) with poster frames (jpg)
assets/audio/         the voice recording of the Playground page
assets/svg/           logo (logo-short.svg = "Ljubica" only, shown on phones) and LinkedIn icon
favicon.ico, favicon-*.png, apple-touch-icon.png,
android-chrome-*.png, site.webmanifest   favicon set (pink "Љ" circle)
og-image.png          1200x630 preview shown when a link is shared (Telegram, Discord, X…)
data/site.json        name, intro text, email, LinkedIn URL, site URL, nav, experience
data/projects.json    the 13 projects (title, tags, thumbnail, hover art, page content)
data/playground.json  the Playground page (optional: without it the page and its nav link are left out)
build.js              checks the data files and regenerates the HTML from them
admin/                browser admin for projects, Playground and About details (see "Admin page")
.github/workflows/deploy.yml   builds and publishes the site on every push to main
```

## Editing content

Two ways, and they can be mixed:

- **In the browser:** the admin page at `/admin/` (see "Admin page" below). No tools needed.
- **By hand:** change `data/site.json` / `data/projects.json` / `data/playground.json`, run `node build.js` (needs Node.js;
  nothing to install) to check the result locally, commit and push.

Either way, every push to `main` runs `.github/workflows/deploy.yml`, which runs `node build.js` and
publishes the result to GitHub Pages. `build.js` checks the data first (titles, addresses, that every
referenced file exists); if something is wrong the workflow fails and the live site stays as it was.

Do not edit the generated `.html` files by hand; the next build overwrites them.

## Admin page (`/admin/`)

`admin/` is a static page (plain HTML/CSS/JS, nothing loaded from elsewhere) for adding, editing,
reordering and deleting projects, for the Playground page (texts, voice recording, camera-roll
albums, motion clips), and for the About text, contact details, experience list, portrait and CV. It talks straight to GitHub's API from the browser:

- **Publish = one commit.** New pictures and videos, the changed `data/*.json` and the removal of files
  nothing refers to any more go into a single commit on `main`. Nothing is ever force-pushed, so any
  publish can be undone with `git revert`.
- **Files are prepared in the browser.** Images wider than 2000px are scaled down and saved as JPG,
  sizes (`w`/`h`) are filled in, video posters are taken from the first frame. Videos are uploaded as
  they are (MP4/H.264, up to 50 MB).
- **Changes made elsewhere are respected.** If `main` moved since the page was opened, a change to a
  data file that was not edited in the admin is taken over; a change to the same file stops the publish.

### How access works

There is no password or secret anywhere in this repository; the page is useless without an access key.

- The **access key** is a GitHub fine-grained personal access token that can do one thing: read and
  write the *contents* of this one repository. It cannot reach other repositories, change repository
  settings, or edit the workflow (GitHub requires a separate "Workflows" permission for that).
- In the browser the key is stored **encrypted** (AES-GCM, key derived from the editor's password with
  PBKDF2-SHA256, 600k rounds) in `localStorage`. The password is typed on each visit and never stored;
  the decrypted key lives only in the open tab.
- The page's Content-Security-Policy allows scripts only from the site itself and network requests
  only to the site and `api.github.com`, so the key cannot be sent anywhere else.
- To cut access off, delete the token on GitHub (Settings → Developer settings → Personal access
  tokens → Fine-grained tokens). It stops working immediately.

### One-time setup

1. Push this folder, then set **Settings → Pages → Build and deployment → Source** to
   **GitHub Actions** (the custom domain setting stays as it is). Until this is switched, changes
   published from the admin are saved to the repository but the live pages are not rebuilt.
2. As the repository owner, create the token: GitHub → Settings → Developer settings → Personal access
   tokens → Fine-grained tokens → Generate new token. *Repository access:* "Only select repositories" →
   this repository. *Permissions:* Repository → **Contents: Read and write** (Metadata: Read-only is
   added automatically). Nothing else. Pick an expiry (up to a year) and note the date: when it
   expires the admin says the key was not accepted, and a new one has to be issued.
3. Send the token to the editor over a private channel. They open `https://<site>/admin/`, paste it
   under "Access key" and choose a password. That browser is now set up; other devices repeat this
   step with the same token.

The repository and branch the admin writes to are set at the top of `admin/admin.js` (`CFG`). For
trying things without GitHub, `admin/?mock` on `localhost` sends the API calls to `/__gh` on the same
server instead.

### About page

`experience` in `data/site.json` is the list under the portrait: `company`, `role`, `period`.
The older `services` key is kept in the file but no longer shown (the Figma About page replaced
it with Experience on 2026-10-12).

### Playground page

`data/playground.json` holds the four cards of `/playground/` (Figma page "Playground"):

```json
{
  "name": { "title": "Say my name", "word": "Ljubica", "phonetic": "LYOO-bee-tsa",
            "audio": "assets/audio/ljubica.m4a", "facts": ["Origin: …", "Meaning: …"] },
  "collection": { "title": "My personal Vučko collection",
                  "media": { "type": "video", "src": "assets/video/playground/vucko.mp4", "poster": "…/vucko.jpg" },
                  "facts": ["One line per row of the list."] },
  "cameraRoll": { "title": "Camera roll",
                  "albums": [ { "title": "Textures", "photos": [ { "src": "assets/img/playground/textures-1.jpg", "w": 912, "h": 880 } ] } ] },
  "motion": { "title": "Motion experiments",
              "clips": [ { "title": "Spring", "type": "video", "src": "…/spring.mp4", "poster": "…/spring.jpg" } ] }
}
```

- `phonetic` is printed between slashes; `audio` (M4A or MP3) is what the speaker button plays. Without
  `audio` the button is left out.
- `collection.media` is an image or a video, shown as a square (a video loops without sound).
- An album shows its first 6 photos: 3 across and 2 down, 2 across and 3 down on phones. Photos fill
  their cell (cropped from the centre), so any proportion works; the current ones are cropped to the
  Figma cells (228 : 220). An album without photos is left out.
- Camera roll and motion are carousels: one album / clip at a time, picked with the names under it or
  the dots above it (arrow keys and swiping work too). One slides out sideways as the next slides
  in (a short fade for visitors who asked for reduced motion); the next one's pictures are fetched a
  step ahead so it does not arrive empty. Left alone, both cards turn by themselves
  (albums every 4 seconds, clips every 6: `PACE_ALBUMS` and `PACE_CLIPS` in `playground.js`); they hold still under the mouse, for 20 seconds after someone picks an album or clip themselves, while the keyboard is in
  the card, off screen, and for visitors who asked for reduced motion or, for the clips, data saving.
  On desktop, scrolling with the pointer over a card steps through its albums / clips in an endless
  loop, so the page does not scroll while the pointer is over one of these two cards. Only the clip that is showing is downloaded and
  played. A clip named Spring, Summer, Autumn or Winter opens first during that season; otherwise the
  first one does. Without JavaScript every album and clip is simply listed.
- The big word is set in Albert Sans (loaded on this page only); everything else is Archivo.
- The four season clips were encoded from Ljubica's WebM exports (her MP4 exports of the same clips are
  blocky): H.264, 1440x960, 30 fps, no audio, `ffmpeg -crf 23 -maxrate 5M -bufsize 10M -preset slower
  -tune film -movflags +faststart`. The WebM files carry uneven timestamps, so the frames are re-timed
  to an even 30 fps (`setpts=N/30/TB`). The grain in Spring and Autumn is what costs the space; the
  5 Mbit/s cap keeps a clip at 5 to 10 MB.
- The page is laid out for the 1920px Figma frame and scales with the window (`--u` in `style.css`
  is one Figma pixel); below 1100px the cards stack in one column. With the cards side by side the
  page also scales to the window's height, so all four cards are on screen without scrolling (the
  footer is below the fold): the cards keep the design's widths and get shorter, so the photos and the
  motion clip, which are cropped to fill their cells, show a wider slice. Windows under about 620px
  high scroll instead.
- Removing `data/playground.json` removes the page and hides its link in the header.

### Project page fields

```json
{
  "slug": "velnea-hand-cream",
  "title": "Velnea Hand Cream",
  "tags": "Packaging Design, Art Direction",
  "year": "2025",
  "thumb": "assets/img/card-velnea.jpg",
  "hover": { "src": "assets/img/hover/hover-velnea.svg" },
  "hero": { "type": "image", "src": "assets/img/velnea/hero.jpg" },
  "about": ["First paragraph.", "Second paragraph."],
  "credits": ["Agency: …", "Photography: …"],
  "gallery": [
    { "src": "assets/img/velnea/01.jpg", "alt": "" },
    [ { "src": "assets/img/velnea/02.jpg" }, { "src": "assets/img/velnea/03.jpg" } ],
    { "type": "video", "src": "assets/video/velnea/clip.mp4", "poster": "assets/video/velnea/clip.jpg" }
  ]
}
```

- `year` is printed as "Year: …" directly under the "My role:" paragraph of `about`.
- `hero.type` is `image` or `video`. Leave `src` empty to show the grey placeholder.
- A gallery entry is one full-width item, or an array of items for a row. Items share the width,
  unless their `w` values add up to more than 1516 (the Figma gallery width): then the row
  becomes a horizontal scroller, each item as wide as in Figma (drag or scroll sideways).
- On phones a multi-item row normally stacks. To keep it side by side as a swipeable strip
  instead, write the row as `{ "mobileScroll": true, "items": [ ... ] }`. Add `"cols": 2` to such a
  row to lay its items out as 2 per line on desktop (e.g. 4 images as a 2x2 block) while the
  phone strip still shows all of them in one swipe.

## Notes

- Link previews: every page carries Open Graph / Twitter meta tags pointing at `og-image.png`.
  They need absolute URLs, so `url` in `data/site.json` must be the address the site is served from
  (now the GitHub Pages URL); change it and rebuild if the site moves to its own domain.

- Card thumbnails (`assets/img/card-*.jpg`) were zoom-cropped by 12px per side (at 2x) on 2026-10-12 to
  drop the white rounded corners baked into the Figma exports, which showed on the dark theme. If a
  thumbnail is re-exported, export it without corner rounding or crop it the same way.
- Light / dark mode: the header toggle sets `data-theme` on `<html>` and saves it in localStorage;
  the site always starts light; dark is only shown after the visitor clicks the toggle. Colours live in the `--bg`, `--fg`,
  `--surface`, `--related-bg`, `--footer-bg/fg` and `--muted` variables at the top of `style.css`.
  The logo and LinkedIn icon use `currentColor` so they follow the theme.

- Project images are exported from Figma (JPG, 2000px wide for full-width blocks, 1200px for half
  blocks). A block with `"src": ""` shows a grey placeholder; such blocks keep their Figma node id
  (`figmaNode`) so the image can be exported later. A Figma `.fig` export is a zip whose `images/`
  folder holds every source image named by the same hash the API uses, so plain image blocks can be
  rebuilt from it without API access (done for the 2026-10-16 update).
- The 13 videos are H.264 mp4 (1920px wide for full-width blocks, 1130px for half
  blocks), silent and looping. Add `"controls": true` to a video item to show the player bar;
  only the Josh campaign film has it, as it keeps its soundtrack.
