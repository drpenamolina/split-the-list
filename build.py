#!/usr/bin/env python3
"""Builds the public, standalone pages from the Apps Script sources.

index.html = Split, clean.html = Clean list, mybeds.html = My Beds saved in the browser only
(local-store.js stands in for Code.gs). The Apps Script project stays the single source:
this inlines Rounds.html where each page includes it, drops the "← My Beds" link, and points
Split <-> Clean list at each other. Outside Apps Script, Split turns off the My Beds features
on its own (GAS is false). Run: python3 build.py  (then commit and push).
"""
import pathlib, re, sys
here = pathlib.Path(__file__).resolve().parent
src = here.parent / "apps-script"
rounds = (src / "Rounds.html").read_text()
inc = "<?!= HtmlService.createHtmlOutputFromFile('Rounds').getContent() ?>"
MYBEDS = r'<a class="back" href="<\?= url \?>" target="_top">← My Beds</a>'

def build(name, out_name, fix):
    page = (src / name).read_text()
    assert page.count(inc) == 1, "Rounds include not found in " + name
    out = fix(page.replace(inc, rounds))
    left = re.findall(r"<\?.*?\?>", out)
    if left: sys.exit("Unresolved Apps Script scriptlets in %s: %s" % (name, left))
    (here / out_name).write_text(out)
    print("%s written (%d KB)" % (out_name, len(out) // 1024))

def split_fix(out):
    out, n = re.subn(r"\s*" + MYBEDS, "", out)
    assert n == 1, "My Beds link not found in Split"
    out, n = re.subn(r'href="<\?= url \?>\?page=clean" target="_blank" rel="noopener"', 'href="clean.html" target="_blank" rel="noopener"', out)
    assert n == 1, "Clean list link not found in Split"
    return out

def clean_fix(out):
    out, n = re.subn(MYBEDS, '<a class="back" href="./">← Split patients</a>', out)
    assert n == 1, "My Beds link not found in Clean"
    return out

build("Split.html", "index.html", split_fix)
build("Clean.html", "clean.html", clean_fix)

def mybeds_fix(out):
    links = {"split": "./", "clean": "clean.html"}
    for page, href in links.items():
        out, n = re.subn(r'href="<\?= url \?>\?page=%s"' % page, 'href="%s"' % href, out)
        assert n == 1, "%s link not found in My Beds" % page
    # The rounds-sheet printer is not published here.
    out, n = re.subn(r'\s*<a class="btn" href="<\?= url \?>\?page=print"[^>]*>[^<]*</a>', "", out)
    assert n == 1, "Rounds sheet link not found in My Beds"
    out, n = re.subn(r"Saved to your sheet\.", "Saved in this browser.", out)
    assert n == 1, "Day-off hint not found in My Beds"
    shim = (here / "local-store.js").read_text()
    i = out.index("<script>")
    out = out[:i] + "<script>\n" + shim + "</script>\n" + out[i:]
    out = out.replace("<head>", "<head>\n<title>My Beds</title>\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1\">", 1)
    return out

def build_plain(name, out_name, fix):
    out = fix((src / name).read_text())
    left = re.findall(r"<\?.*?\?>", out)
    if left: sys.exit("Unresolved Apps Script scriptlets in %s: %s" % (name, left))
    (here / out_name).write_text(out)
    print("%s written (%d KB)" % (out_name, len(out) // 1024))

build_plain("Index.html", "mybeds.html", mybeds_fix)
