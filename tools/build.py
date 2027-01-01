#!/usr/bin/env python3
"""Build the atlas.

Reads   content/atlas.json
Writes  index.html, 404.html, worlds/<slug>/index.html,
        assets/js/worlds.data.js, sitemap.xml, robots.txt

Standard library only:   python tools/build.py
"""
from __future__ import annotations

import html
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "content" / "atlas.json").read_text(encoding="utf-8"))
SITE = DATA["site"]
HOME = DATA["home"]
WORLDS = DATA["worlds"]
BY_SLUG = {w["slug"]: w for w in WORLDS}
VERSION = "0"
FONTS = ("https://fonts.bunny.net/css?family=cormorant-garamond:300,300i,400,400i,500"
         "|hanken-grotesk:300,400,500|dm-mono:300,400&display=swap")


# ───────────────────────── helpers ─────────────────────────
def esc(s) -> str:
    return html.escape(str(s), quote=True)


def fmt(s: str) -> str:
    """Escape, then allow *emphasis* and `code`."""
    out = esc(s)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*([^*\n]+)\*", r"<em>\1</em>", out)
    return out


def plain(s: str) -> str:
    return re.sub(r"[*`]", "", s)


def when(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def long_date(iso: str) -> str:
    d = when(iso)
    return f"{d.day} {d:%b %Y}"


def short_date(iso: str) -> str:
    return f"{when(iso):%b %Y}"


def no(w) -> str:
    return f"{WORLDS.index(w) + 1:02d}"


def languages(w, limit=4):
    """[(name, percent)] — largest first, the tail folded into 'Other'."""
    langs = sorted(w.get("languages", {}).items(), key=lambda kv: -kv[1])
    total = sum(v for _, v in langs) or 1
    head = [(k, v / total * 100) for k, v in langs[:limit]]
    rest = sum(v for _, v in langs[limit:]) / total * 100
    if rest >= 0.05:
        head.append(("Other", rest))
    return head


def pct(v: float) -> str:
    if v >= 99.95:
        return "100%"
    return f"{v:.0f}%" if v >= 10 else f"{v:.1f}%"


def composition_short(w) -> str:
    langs = languages(w, 2)
    if not langs:
        return "—"
    if len(langs) == 1 or langs[0][1] >= 97:
        return langs[0][0]
    return f"{langs[0][0]} · {langs[1][0]}" if langs[1][0] != "Other" else langs[0][0]


def label(*parts) -> str:
    return " <i>·</i> ".join(esc(p) for p in parts if p)


ARROW = '<span class="arrow" aria-hidden="true">→</span>'
ARROW_OUT = '<span class="arrow arrow--out" aria-hidden="true">↗</span>'
MARK = ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">'
        '<circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none"/>'
        '<ellipse class="orbit" cx="12" cy="12" rx="10.5" ry="4.2" transform="rotate(-24 12 12)" opacity=".75"/></svg>')


# ───────────────────────── shell ─────────────────────────
def document(*, title, desc, root, path, page, body, attrs="", og=None, jsonld=None) -> str:
    url = SITE["url"].rstrip("/") + "/" + path.lstrip("/")
    og_url = SITE["url"].rstrip("/") + "/" + (og or "assets/share.jpg")
    ld = f'\n<script type="application/ld+json">{json.dumps(jsonld, ensure_ascii=False)}</script>' if jsonld else ""
    return f"""<!doctype html>
<html lang="en" class="no-js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
<meta name="theme-color" content="#05060a">
<meta name="color-scheme" content="dark">
<link rel="canonical" href="{esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{esc(SITE['name'])}">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{esc(url)}">
<meta property="og:image" content="{esc(og_url)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="{root}favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.bunny.net" crossorigin>
<link rel="stylesheet" href="{FONTS}">
<link rel="stylesheet" href="{root}assets/css/atlas.css?v={VERSION}">
<script>(function(d){{var c=d.className.replace('no-js','js');try{{var m=localStorage.getItem('atlas-motion');if(m?m==='off':matchMedia('(prefers-reduced-motion: reduce)').matches)c+=' still'}}catch(e){{}}d.className=c}})(document.documentElement)</script>
<script type="module" src="{root}assets/js/app.js?v={VERSION}"></script>{ld}
</head>
<body>
<canvas id="sky" aria-hidden="true"></canvas>
<a class="skip" href="#main">Skip to content</a>
<div id="app" data-page="{page}" data-root="{root}"{attrs}>
{mast(root)}
{body}
{colophon(root)}
</div>
<div class="sr-only" id="announcer" aria-live="polite" aria-atomic="true"></div>
<noscript><style>[data-reveal]{{opacity:1!important;transform:none!important;filter:none!important}}</style></noscript>
</body>
</html>
"""


def mast(root: str) -> str:
    return f"""<header class="mast">
  <a class="mast__mark" href="{root or './'}" aria-label="{esc(SITE['owner'])}, home">{MARK}<span>{esc(SITE['owner'])}</span></a>
  <nav class="mast__nav" aria-label="Site">
    <a href="{root}#play">Play</a>
    <a href="{root}#index">Index</a>
    <a href="{esc(SITE['github'])}" target="_blank" rel="noopener">GitHub<span aria-hidden="true"> ↗</span><span class="sr-only"> (opens in a new tab)</span></a>
  </nav>
</header>"""


def colophon(root: str) -> str:
    return f"""<footer class="colophon">
  <p>{fmt(SITE['colophon'])}</p>
  <div class="colophon__set">
    <a href="{esc(SITE['github'])}" target="_blank" rel="noopener">github.com/{esc(SITE['owner'])}<span aria-hidden="true"> ↗</span><span class="sr-only"> (opens in a new tab)</span></a>
    <span>Set in Cormorant Garamond, Hanken Grotesk and DM Mono.</span>
  </div>
  <button class="motion" type="button" aria-pressed="false" data-motion>Motion</button>
</footer>"""


# ───────────────────────── shared pieces ─────────────────────────
def src(root: str, path: str) -> str:
    return esc(path if path.startswith("http") else root + path)


def tags(w) -> str:
    return label(w["kind"], w["platform"])


def cover(w, root: str) -> str:
    c = w["render"]
    if w.get("cover"):
        return f'<img src="{src(root, w["cover"])}" alt="" width="960" height="600" loading="lazy" decoding="async">'
    icon = f'<img class="blank__icon" src="{src(root, w["icon"])}" alt="" width="96" height="96" loading="lazy" decoding="async">' if w.get("icon") else ""
    return (f'<span class="blank" style="--o-a:{c["colA"]};--o-b:{c["colB"]};--o-c:{c["colC"]}">'
            f'<span class="blank__orb"></span><span class="blank__view" data-emblem="{w["slug"]}" data-view="close" aria-hidden="true"></span>{icon}<span class="blank__note">No screenshots yet</span></span>')


def card(w, root: str, i=0) -> str:
    badge = '<span class="card__badge">Plays in your browser</span>' if w.get("embed") and w["kind"] == "Game" else ""
    return f"""      <li class="card" data-reveal style="--i:{i};--w-a:{w['accent'][0]}">
        <a href="{root}worlds/{w['slug']}/" data-card="{w['slug']}">
          <span class="card__cover">{cover(w, root)}{badge}</span>
          <span class="card__body">
            <span class="card__text">
              <span class="card__name">{esc(w['name'])}</span>
              <span class="card__tag">{fmt(w['tagline'])}</span>
              <span class="label">{tags(w)}</span>
            </span>
            <span class="card__emblem" data-emblem="{w['slug']}" aria-hidden="true"></span>
          </span>
        </a>
      </li>"""


def stage(w, root: str, play=True, auto=False) -> str:
    shots = w.get("shots", [])
    live = w.get("links", {}).get("live")
    can_play = play and w.get("embed") and live
    play_btn = (f'<button class="stage__play" type="button" data-play="{esc(live)}" data-title="{esc(w["name"])}">'
                f'<span class="stage__tri" aria-hidden="true"></span>{"Play" if w["kind"] == "Game" else "Open"} it here</button>') if can_play else ""
    if not shots:
        c = w["render"]
        icon = f'<img class="blank__icon" src="{src(root, w["icon"])}" alt="" width="96" height="96">' if w.get("icon") else ""
        return f"""<div class="stage">
      <div class="stage__screen stage__screen--empty" data-planet="{w['slug']}" data-view="close" style="--o-a:{c['colA']};--o-b:{c['colB']};--o-c:{c['colC']}">
        <span class="blank__orb" aria-hidden="true"></span>{icon}
      </div>
      <div class="stage__bar"><p class="stage__cap">No screenshots of {esc(w['name'])} have been published yet. {'What it is and how to run it are below.' if w.get('run') else 'What is in it is described below.'}</p></div>
    </div>"""
    first = shots[0]
    thumbs = "\n".join(
        f'        <button class="thumb{" is-on" if k == 0 else ""}" type="button" data-shot="{k}" data-src="{src(root, s["src"])}" data-cap="{esc(s["caption"])}" '
        f'aria-pressed="{"true" if k == 0 else "false"}" aria-label="Screenshot {k + 1} of {len(shots)}: {esc(s["caption"])}">'
        f'<img src="{src(root, s["thumb"])}" alt="" loading="lazy" decoding="async"></button>'
        for k, s in enumerate(shots))
    return f"""<div class="stage" data-stage{' data-auto' if auto else ''}>
      <div class="stage__screen" data-screen>
        <img class="stage__img" data-main src="{src(root, first['src'])}" alt="{esc(first['alt'])}" decoding="async">
        {play_btn}
      </div>
      <div class="stage__bar">
        <p class="stage__cap" data-cap>{esc(first['caption'])}</p>
        <span class="stage__tools">
          <button class="stage__tool" type="button" data-full hidden>Full screen</button>
          <button class="stage__tool" type="button" data-stop hidden>Close</button>
          <span class="stage__count" data-count aria-hidden="true">1 / {len(shots)}</span>
        </span>
      </div>
      <div class="stage__thumbs" role="group" aria-label="Screenshots of {esc(w['name'])}">
{thumbs}
      </div>
    </div>"""


def out_link(href, text, cls="btn") -> str:
    return f'<a class="{cls}" href="{esc(href)}" target="_blank" rel="noopener">{esc(text)} {ARROW_OUT}<span class="sr-only"> (opens in a new tab)</span></a>'


# ───────────────────────── landing ─────────────────────────
def catalogue_row(w) -> str:
    return f"""        <li class="catalogue__row" data-reveal><a href="worlds/{w['slug']}/" data-world-link="{w['slug']}" style="--row-a:{w['accent'][0]}">
          <span class="catalogue__no">{no(w)}</span>
          <span class="catalogue__name">{esc(w['name'])}</span>
          <span class="catalogue__meta catalogue__meta--class">{esc(w['kind'])} <i>·</i> {esc(w['platform'])}</span>
          <span class="catalogue__meta catalogue__meta--made">{esc(composition_short(w))}</span>
          <span class="catalogue__meta catalogue__meta--when"><time datetime="{esc(w['pushed'])}" data-live="pushed" data-repo="{esc(w['repo'])}" data-format="short">{short_date(w['pushed'])}</time></span>
          <span class="catalogue__go" aria-hidden="true">→</span>
        </a></li>"""


def shelf(s) -> str:
    items = [w for w in WORLDS if w.get("shelf") == s["id"]]
    if not items:
        return ""
    note = f'<p class="shelf__note" data-reveal style="--i:1">{fmt(s["note"])}</p>' if s.get("note") else ""
    return f"""  <section class="shelf" id="{s['id']}" aria-labelledby="shelf-{s['id']}">
    <div class="shelf__head">
      <h2 class="shelf__title" id="shelf-{s['id']}" data-reveal>{fmt(s['title'])}</h2>
      {note}
    </div>
    <ul class="cards">
{chr(10).join(card(w, "", i) for i, w in enumerate(items))}
    </ul>
  </section>"""


def render_atlas() -> str:
    h = HOME
    f = BY_SLUG[h["featured"]]
    acts = f'<a class="btn btn--light" href="worlds/{f["slug"]}/">See the game {ARROW}</a>' + out_link(f["links"]["repo"], "Source on GitHub")
    body = f"""<main id="main" tabindex="-1">
  <section class="first-light" aria-labelledby="first-light-title">
    <div class="first-light__title">
      <p class="label" data-reveal data-at="2100">{label(*h['eyebrow'])}</p>
      <h1 class="display" id="first-light-title" data-reveal data-at="2500">{fmt(h['title'])}</h1>
      <p class="first-light__sub" data-reveal data-at="3500">{fmt(h['sub'])}</p>
    </div>
    <a class="cue" href="#featured" data-reveal data-at="4500"><span>{esc(h['cue'])}</span><span class="cue__line" aria-hidden="true"></span></a>
  </section>

  <section class="spotlight" id="featured" aria-labelledby="featured-title" style="--w-a:{f['accent'][0]};--w-b:{f['accent'][1]}">
    <div class="spotlight__stage" data-reveal>
    {stage(f, "", play=False, auto=True)}
    </div>
    <div class="spotlight__info">
      <p class="label" data-reveal>{label('Featured', f['kind'], f['platform'])}</p>
      <h2 class="spotlight__title" id="featured-title" data-reveal style="--i:1"><a href="worlds/{f['slug']}/">{esc(f['name'])}</a></h2>
      <p class="tagline" data-reveal style="--i:2">{fmt(f['tagline'])}</p>
      <p class="spotlight__gist" data-reveal style="--i:3">{fmt(f['gist'])}</p>
      <p class="actions" data-reveal style="--i:4">{acts}</p>
    </div>
  </section>

{chr(10).join(x for x in (shelf(s) for s in h['shelves']) if x)}

  <section class="system" id="index" aria-labelledby="system-title">
    <div class="system__head">
      <p class="label" data-reveal>{esc(h['index_label'])}</p>
      <h2 class="system__title" id="system-title" data-reveal style="--i:1">{fmt(h['index_title'])}</h2>
      <p class="system__lede" data-reveal style="--i:2">{fmt(h['index_lede'])}</p>
    </div>
    <div class="orrery" aria-hidden="true"></div>
    <ol class="catalogue">
{chr(10).join(catalogue_row(w) for w in WORLDS)}
    </ol>
  </section>
</main>"""
    ld = {
        "@context": "https://schema.org", "@type": "WebSite",
        "name": SITE["name"], "url": SITE["url"], "description": SITE["description"],
        "author": {"@type": "Person", "name": SITE["owner"], "url": SITE["github"]},
    }
    return document(title=SITE["title"], desc=SITE["description"], root="", path="", page="atlas", body=body, jsonld=ld)


# ───────────────────────── project pages ─────────────────────────
def passage(title: str, inner: str, wide=False, ident="") -> str:
    hid = f"p-{ident}" if ident else ""
    cls = "passage passage--wide" if wide else "passage"
    return f"""  <section class="{cls}" aria-labelledby="{hid}">
    <h2 class="label" id="{hid}" data-reveal>{esc(title)}</h2>
    <div class="passage__main">
{inner}
    </div>
  </section>"""


def render_world(w) -> str:
    i = WORLDS.index(w)
    nxt = WORLDS[(i + 1) % len(WORLDS)]
    root = "../../"
    links = w.get("links", {})
    live = links.get("live")
    game = w["kind"] == "Game"

    acts = []
    if live and w.get("embed"):
        acts.append(f'<button class="btn btn--light" type="button" data-play-go><span class="stage__tri" aria-hidden="true"></span>{"Play" if game else "Open"} it here</button>')
        acts.append(out_link(live, "Open in a new tab"))
        acts.append(out_link(links["repo"], "Source on GitHub"))
    elif links.get("download"):
        # a direct file: it downloads where you are, so no new tab
        acts.append(f'<a class="btn btn--light" href="{esc(links["download"])}" rel="noopener">{esc(links.get("download_label", "Download"))} <span class="arrow" aria-hidden="true">↓</span></a>')
        if links.get("repo"): acts.append(out_link(links["repo"], "Source on GitHub"))
    elif links.get("repo"):
        acts.append(out_link(links["repo"], "Get it on GitHub", "btn btn--light"))
    else:
        acts.append('<span class="buybox__soon">In development. Not released yet.</span>')

    facts = [(f["label"], fmt(f["value"])) for f in w.get("facts", [])]
    facts.append(("Started", f'<time datetime="{esc(w["created"])}">{long_date(w["created"])}</time>'))
    facts.append(("Last update", f'<time datetime="{esc(w["pushed"])}" data-live="pushed" data-repo="{esc(w["repo"])}" data-format="long">{long_date(w["pushed"])}</time>'))
    if links.get("repo"):
        facts.append(("Licence", esc(w.get("license") or "Not stated")))
    facts_html = "\n".join(f"        <div><dt>{esc(k)}</dt><dd>{v}</dd></div>" for k, v in facts)
    langs = languages(w)
    bar = "".join(f'<span style="flex:{max(v, 0.6):.2f}"></span>' for _, v in langs)
    legend = "".join(f"<li>{esc(k)}<b>{pct(v)}</b></li>" for k, v in langs)

    sections = []
    prose = "\n".join(f"        <p>{fmt(p)}</p>" for p in w.get("overview", []))
    sections.append(passage("About", f"""      <p class="lede" data-reveal>{fmt(w['lede'])}</p>
      <div class="prose" data-reveal style="--i:1">
{prose}
      </div>""", ident="about"))

    if w.get("figures"):
        figs = "\n".join(
            f'        <li class="figure" data-reveal style="--i:{k}"><span class="figure__n">{esc(f["value"])}</span><span class="label">{esc(f["label"])}</span></li>'
            for k, f in enumerate(w["figures"]))
        sections.append(passage("In numbers", f'      <ul class="figures">\n{figs}\n      </ul>', wide=True, ident="numbers"))

    if w.get("features"):
        feats = "\n".join(
            f'        <li data-reveal><h3>{fmt(f["title"])}</h3><p>{fmt(f["text"])}</p></li>' for f in w["features"])
        sections.append(passage("Features", f'      <ol class="features">\n{feats}\n      </ol>', ident="features"))

    if w.get("controls"):
        rows = "\n".join(f'          <tr><th scope="row">{esc(k)}</th><td>{esc(v)}</td></tr>' for k, v in w["controls"])
        sections.append(passage("Controls" if game else "Keys", f"""      <table class="keys" data-reveal>
        <tbody>
{rows}
        </tbody>
      </table>""", ident="controls"))

    if w.get("run"):
        steps = "\n".join(f"        <li>{fmt(s)}</li>" for s in w["run"])
        note = f'\n      <p class="steps__note" data-reveal style="--i:1">{fmt(w["run_note"])}</p>' if w.get("run_note") else ""
        sections.append(passage("How to run it", f'      <ol class="steps" data-reveal>\n{steps}\n      </ol>{note}', ident="run"))

    others = [x for x in WORLDS if x is not w and x is not nxt]
    same = [x for x in others if x["kind"] == w["kind"]] + [x for x in others if x["kind"] != w["kind"]]
    more = "\n".join(card(x, root, k) for k, x in enumerate(same[:3]))

    body = f"""<main id="main" tabindex="-1" style="--w-a:{w['accent'][0]};--w-b:{w['accent'][1]}">
  <header class="store-head">
    <div class="store-head__text">
      <a class="link store-head__back" href="{root}#{w.get('shelf', 'featured')}" data-reveal><span aria-hidden="true">←</span> All projects</a>
      <p class="label" data-reveal style="--i:1">{label(w['kind'], w['platform'], w.get('status'))}</p>
      <h1 class="display" data-reveal style="--i:2">{esc(w['name'])}</h1>
      <p class="tagline" data-reveal style="--i:3">{fmt(w['tagline'])}</p>
    </div>
    <span class="store-head__planet" data-planet="{w['slug']}" aria-hidden="true"></span>
  </header>

  <div class="store">
    <div class="store__main" data-reveal style="--i:4">
    {stage(w, root)}
    </div>
    <aside class="buybox" data-reveal style="--i:5" aria-label="About {esc(w['name'])}">
      <p class="buybox__gist">{fmt(w['gist'])}</p>
      <p class="buybox__acts">{''.join(acts)}</p>
      <dl class="facts facts--tight">
{facts_html}
      </dl>
      <div class="buybox__made">
        <div class="bar" role="img" aria-label="{esc('Languages: ' + ', '.join(f'{k} {pct(v)}' for k, v in langs))}">{bar}</div>
        <ul class="legend" aria-hidden="true">{legend}</ul>
      </div>
    </aside>
  </div>

{chr(10).join(sections)}

  <section class="shelf shelf--more" aria-labelledby="more-title">
    <div class="shelf__head"><h2 class="shelf__title" id="more-title" data-reveal>More to see</h2></div>
    <ul class="cards">
{more}
    </ul>
  </section>

  <nav class="onward" aria-label="Next project">
    <a href="../{nxt['slug']}/">
      <span class="label" data-reveal>{label('Next', nxt['kind'], nxt['platform'])}</span>
      <span class="display" data-reveal style="--i:1">{esc(nxt['name'])}</span>
      <span class="tagline" data-reveal style="--i:2">{fmt(nxt['tagline'])}</span>
      <span class="link onward__go" data-reveal style="--i:3">Continue {ARROW}</span>
    </a>
  </nav>
</main>"""
    ld = {
        "@context": "https://schema.org", "@type": "VideoGame" if game else "SoftwareApplication",
        "name": w["name"], "description": plain(w["gist"]),
        "author": {"@type": "Person", "name": SITE["owner"], "url": SITE["github"]},
        "dateCreated": w["created"], "dateModified": w["pushed"],
    }
    if w.get("license"):
        ld["license"] = w["license"]
    if live or links.get("repo"):
        ld["url"] = live or links["repo"]
    og = w["cover"] if w.get("cover") and not w["cover"].startswith("http") else None
    return document(
        title=f"{w['name']} — {SITE['name']}", desc=plain(w["gist"]),
        root=root, path=f"worlds/{w['slug']}/", page="world", body=body,
        attrs=f' data-world="{w["slug"]}" data-next="{nxt["slug"]}"', og=og, jsonld=ld)


def render_lost() -> str:
    base = SITE.get("base", "/")
    body = f"""<main id="main" tabindex="-1">
  <section class="lost">
    <p class="label" data-reveal>404 <i>·</i> Uncharted</p>
    <h1 class="display" data-reveal style="--i:1">Nothing <em>orbits</em> here</h1>
    <p data-reveal style="--i:2">This patch of sky is empty. The page may have moved, or it was never charted.</p>
    <a class="link" href="{base}" data-reveal style="--i:3">Back to the start {ARROW}</a>
  </section>
</main>"""
    return document(title=f"Uncharted — {SITE['name']}", desc="This page could not be found.", root=base, path="404.html", page="lost", body=body)


# ───────────────────────── data module for the engine ─────────────────────────
def extent(r) -> float:
    ring = r.get("ring", [0, 0, 0, 0])
    e = 1.08
    if r.get("atmoAmt", 0) > 0.01:
        e = 1.5 + 0.25 * r["atmoAmt"]
    if r["type"] == 6:
        e = 2.9
    if ring[1] > ring[0]:
        e = max(e, ring[1] * 1.06)
    return round(e, 3)


def data_module() -> str:
    worlds = {}
    for w in WORLDS:
        r = dict(w["render"])
        r.setdefault("ring", [0, 0, 0, 0])
        r["extent"] = extent(r)
        worlds[w["slug"]] = {
            "id": w["slug"], "repo": w["repo"] if w.get("links", {}).get("repo") else "", "name": w["name"],
            "render": r, "sky": w["sky"], "orbit": w.get("orbit", {}),
        }
    star = dict(HOME["star"]); star.setdefault("ring", [0, 0, 0, 0]); star["extent"] = extent(star)
    home = {"sky": HOME["sky"], "limb": HOME["limb"], "star": star}
    site = {"owner": SITE["owner"], "self": SITE.get("self_repo", "")}
    j = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":"))
    return (
        "// Generated by tools/build.py from content/atlas.json — do not edit by hand.\n"
        f"export const SITE = {j(site)};\n"
        f"export const HOME = {j(home)};\n"
        f"export const ORDER = {j([w['slug'] for w in WORLDS])};\n"
        f"export const WORLDS = {j(worlds)};\n"
    )


# ───────────────────────── write ─────────────────────────
def stamp_assets() -> str:
    """Give every script and stylesheet address a version, so browsers never mix old and new files."""
    import hashlib
    js = ROOT / "assets" / "js"
    strip = lambda t: re.sub(r"(\.js)\?v=\w+", r"\1", t)
    h = hashlib.sha1()
    for f in sorted(js.glob("*.js")):
        h.update(strip(f.read_text(encoding="utf-8")).encode())
    h.update((ROOT / "assets" / "css" / "atlas.css").read_bytes())
    v = h.hexdigest()[:10]
    for f in js.glob("*.js"):
        t = f.read_text(encoding="utf-8")
        n = re.sub(r"(from '\./[\w.]+\.js)(\?v=\w+)?'", rf"\1?v={v}'", t)
        if n != t:
            f.write_text(n, encoding="utf-8", newline="\n")
    return v


def write(rel: str, text: str) -> None:
    p = ROOT / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8", newline="\n")


def main() -> int:
    write("assets/js/worlds.data.js", data_module())
    global VERSION
    VERSION = stamp_assets()
    write("index.html", render_atlas())
    write("404.html", render_lost())
    for w in WORLDS:
        write(f"worlds/{w['slug']}/index.html", render_world(w))
    write("assets/js/worlds.data.js", data_module())
    urls = [SITE["url"]] + [f"{SITE['url'].rstrip('/')}/worlds/{w['slug']}/" for w in WORLDS]
    write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
          + "".join(f"  <url><loc>{esc(u)}</loc></url>\n" for u in urls) + "</urlset>\n")
    write("robots.txt", f"User-agent: *\nAllow: /\nSitemap: {SITE['url'].rstrip('/')}/sitemap.xml\n")
    write(".nojekyll", "")
    print(f"built {len(WORLDS)} worlds in {ROOT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
