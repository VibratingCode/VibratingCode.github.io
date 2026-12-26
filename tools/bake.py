#!/usr/bin/env python3
"""Build the worlds as pictures:   python tools/bake.py [slug ...]

Needs a graphics card, Edge or Chrome, and Pillow (pip install pillow).
Run it after changing a world's colours or seed in content/atlas.json, its
`kind` in assets/js/looks.js, or the terrain in tools/bake.js.

Each picture is four squares wide: two slopes, shine-or-light, colour.
  assets/worlds/<slug>/s.webp       all six faces, small
  assets/worlds/<slug>/0…5.webp     one face each, full detail
  assets/worlds/<slug>/m0…m5.webp   the same for phones
"""
import base64, functools, io, json, sys, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parent))
from cdp import Browser

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "worlds"
BLOCKS = 224

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

JS = """(async()=>{const [{face},{lookFor},{WORLDS}]=await Promise.all([import('/tools/bake.js'),import('/assets/js/looks.js'),import('/assets/js/worlds.data.js')]);
const hx=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255);const w=WORLDS['%s'];const r=w?w.render:{seed:1,colA:'#000000',colB:'#000000',colC:'#000000',colD:'#000000'};const kind=w?lookFor('%s',r).kind:11;
if(%d<0)return String(kind);const o=face({kind,seed:r.seed,cols:[r.colA,r.colB,r.colC,r.colD].map(hx),size:%d,f:%d});
const b=u=>{let s='';for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};return o.map(b).join('|')})()"""

def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    slugs = sys.argv[1:] or [w["slug"] for w in json.loads((ROOT / "content/atlas.json").read_text(encoding="utf-8"))["worlds"]] + ["clouds"]
    total = 0
    with Browser(width=200, height=200) as b:
        b.goto(f"http://127.0.0.1:{server.server_port}/robots.txt", settle=.2)
        for s in slugs:
            kind = int(b.js(JS % (s, s, -1, 0, 0)))
            if kind == 8: continue                                    # stars are drawn, not built
            size = BLOCKS if kind == 6 else 1024
            d = OUT / s; d.mkdir(parents=True, exist_ok=True); strips = []
            for f in range(6):
                n, a = (Image.frombytes("RGBA", (size, size), base64.b64decode(x)) for x in b.js(JS % (s, s, 0, size, f)).split("|"))
                if kind == 11: strips.append(n.getchannel(0)); continue
                im = Image.new("RGB", (size * 4, size))
                planes = n.split()
                if kind == 6: planes = (a.getchannel(3), planes[0], planes[2])       # blocks keep their height
                for i in range(3): im.paste(Image.merge("RGB", [planes[i]] * 3), (i * size, 0))
                im.paste(a.convert("RGB") if kind != 6 else Image.merge("RGB", a.split()[:3]), (3 * size, 0)); strips.append(im)
            def save(im, name, q):
                nonlocal total
                im.save(d / name, "WEBP", **({"lossless": True, "quality": 90} if kind == 6 else {"quality": q}), method=5); total += (d / name).stat().st_size
            def stack(k):
                w, h = strips[0].size; o = Image.new(strips[0].mode, (w * k // size, k * 6))
                for f, im in enumerate(strips): o.paste(im if k == size else im.resize((w * k // size, k), Image.LANCZOS, reducing_gap=None), (0, f * k))
                return o
            for old in d.glob("*.webp"): old.unlink()
            if kind == 6: save(stack(size), "s.webp", 90)
            elif kind == 11: save(stack(512), "s.webp", 80)
            else:
                save(stack(128), "s.webp", 86)
                for f, im in enumerate(strips): save(im, f"{f}.webp", 80); save(im.resize((2048, 512), Image.LANCZOS), f"m{f}.webp", 80)
            print(f"{s:16} kind {kind:2}  " + "  ".join(f"{p.name} {p.stat().st_size // 1024}K" for p in sorted(d.glob('*.webp')) if p.name[0] in 's0m' and p.name != 'm1.webp')[:90], flush=True)
    print(f"{total / 1e6:.1f} MB in all")

if __name__ == "__main__":
    main()
