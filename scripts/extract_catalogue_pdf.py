"""
Reads the "Printex Illustrated Spare-Parts Catalogue" PDF (generated from the inventory list)
and pulls out, with no third-party libraries:

    <outdir>/jpg/<SKU>.jpg   the photo printed on each part's card (562 of them)
    <outdir>/cards.json      per card: SKU, page, printed lines, stock text, photo basis
    <outdir>/parts.json      per SKU: cleaned name + part number, photo basis, image source site

    python scripts/extract_catalogue_pdf.py <catalogue.pdf> <outdir>
    python scripts/build_catalogue_media.py <outdir>

The PDF is a ReportLab file: every image is an ASCII85+DCT (JPEG) XObject, so the JPEG
bytes are recovered without re-encoding.
"""
import re, sys, zlib, base64, json, os
pdf, outdir = sys.argv[1], sys.argv[2]
b = open(pdf,'rb').read()
objs = {}
for m in re.finditer(rb'(?m)^(\d+) 0 obj\s*(.*?)endobj', b, re.S):
    objs[int(m.group(1))] = m.group(2)

def stream_of(body):
    i = body.find(b'stream')
    if i < 0: return None, body
    head = body[:i]
    data = body[i+6:]
    if data.startswith(b'\r\n'): data = data[2:]
    elif data.startswith(b'\n'): data = data[1:]
    j = data.rfind(b'endstream')
    data = data[:j].rstrip(b'\r\n') if j >= 0 else data
    return data, head

def decode(data, head):
    filt = re.search(rb'/Filter\s*\[?([^\]/>]*(?:/\w+\s*)+)\]?', head)
    names = re.findall(rb'/(\w+Decode)', filt.group(0)) if filt else []
    for n in names:
        if n == b'ASCII85Decode':
            d = data.strip()
            if d.endswith(b'~>'): d = d[:-2]
            data = base64.a85decode(d, adobe=False)
        elif n == b'FlateDecode':
            data = zlib.decompress(data)
        elif n == b'DCTDecode':
            pass
    return data, names

pages = []
for num, body in objs.items():
    if re.search(rb'/Type\s*/Page(?!s)', body) and b'/Contents' in body:
        pages.append((num, body))
print('pages', len(pages))

# page order via /Kids of the Pages node
kids = []
for num, body in objs.items():
    if re.search(rb'/Type\s*/Pages', body):
        kids += [int(x) for x in re.findall(rb'(\d+) 0 R', re.search(rb'/Kids\s*\[(.*?)\]', body, re.S).group(1))]
pagemap = dict(pages)
order = [k for k in kids if k in pagemap]
print('ordered', len(order))

os.makedirs(outdir, exist_ok=True)
result = []
for pi, pnum in enumerate(order, 1):
    body = pagemap[pnum]
    cm = re.search(rb'/Contents\s+(\d+) 0 R', body)
    data, head = stream_of(objs[int(cm.group(1))])
    content, _ = decode(data, head)
    # xobject name -> object number
    xo = {}
    rm = re.search(rb'/Resources\s*(\d+) 0 R', body)
    res = objs[int(rm.group(1))] if rm else body
    for nm, on in re.findall(rb'/(\S+)\s+(\d+) 0 R', (re.search(rb'/XObject\s*<<(.*?)>>', res, re.S) or re.search(rb'/XObject\s*<<(.*?)>>', body, re.S) or [None,b''])[1]):
        xo[nm] = int(on)
    items = []
    # images: q w 0 0 h x y cm /Name Do
    for m in re.finditer(rb'q\s+([\d.\-]+)\s+0\s+0\s+([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s+cm\s*/(\S+)\s+Do', content):
        w,h,x,y,nm = float(m.group(1)),float(m.group(2)),float(m.group(3)),float(m.group(4)),m.group(5)
        items.append(('img', x, y, w, h, xo.get(nm)))
    # text
    cur = [0,0]
    for m in re.finditer(rb'BT\s*(?:[\d.\-]+\s+[\d.\-]+\s+[\d.\-]+\s+[\d.\-]+\s+[\d.\-]+\s+[\d.\-]+\s+Tm|1 0 0 1 ([\d.\-]+) ([\d.\-]+) Tm)?(.*?)ET', content, re.S):
        pass
    texts = []
    for m in re.finditer(rb'BT(.*?)ET', content, re.S):
        blk = m.group(1)
        pos = re.search(rb'1 0 0 1 ([\d.\-]+) ([\d.\-]+) Tm', blk)
        t = b''.join(re.findall(rb'\((.*?)(?<!\\)\)\s*Tj', blk, re.S))
        if pos and t:
            texts.append((float(pos.group(1)), float(pos.group(2)), t.decode('latin1')))
    result.append({'page': pi, 'imgs': items, 'texts': texts})
json.dump(result, open(os.path.join(outdir,'pages.json'),'w'), indent=0)


jpgdir = os.path.join(outdir, 'jpg'); os.makedirs(jpgdir, exist_ok=True)
cards = []
cache = {}
def jpeg_for(onum):
    if onum in cache: return cache[onum]
    data, head = stream_of(objs[onum])
    raw, names = decode(data, head)
    assert raw[:2] == b'\xff\xd8', (onum, names)
    cache[onum] = raw
    return raw
for pg in result:
    labels = [(x,y,t) for x,y,t in pg['texts'] if re.fullmatch(r'PTX-[A-Z]\d{3}', t)]
    for kind, ix, iy, iw, ih, onum in [i for i in pg['imgs']]:
        # label whose x ~ image x and just below it
        best = None
        for lx, ly, t in labels:
            if lx - 2 <= ix + iw/2 <= lx + 172 and ly < iy and iy - ly < 200 and (best is None or ly > best[1]):
                best = (lx, ly, t)
        if not best: print('NO LABEL', pg['page'], ix, iy); continue
        lx, ly, sku = best
        lines = sorted([(y, t) for x, y, t in pg['texts'] if abs(x - lx) < 1 and ly - 40 < y <= ly + 0.1 and t != sku], reverse=True)
        # status text is on the same y as sku but different x
        status = [t for x, y, t in pg['texts'] if abs(y - ly) < 0.6 and x > lx + 60 and x < lx + 200]
        src = [t for x, y, t in pg['texts'] if t in ('type photo', 'part no. matched') and abs(x - (ix + iw/2)) < 90 and iy - 10 < y < iy + 4]
        # the "type photo" caption sits at the bottom edge of the image box (y ~ ly+16)
        src = [t for x, y, t in pg['texts'] if t in ('type photo','part no. matched') and abs(x - (lx + 63)) < 70 and ly < y < ly + 22]
        open(os.path.join(jpgdir, sku + '.jpg'), 'wb').write(jpeg_for(onum))
        cards.append({'sku': sku, 'page': pg['page'], 'obj': onum, 'lines': [t for y, t in lines], 'status': status[0] if status else '', 'photo_basis': src[0] if src else ''})
json.dump(cards, open(os.path.join(outdir, 'cards.json'), 'w'), indent=1)
print('cards', len(cards), 'unique skus', len({c['sku'] for c in cards}), 'unique objs', len({c['obj'] for c in cards}))



import collections
pages = result
# source index (pages 82-84): sku at x~40, domain at x~120 on the same line
src = {}
for pg in pages:
    if pg['page'] >= 82:
        rows = collections.defaultdict(dict)
        for x, y, t in pg['texts']:
            rows[(round(y, 1), 0 if x < 60 else 1 if x < 160 else 2 if x < 340 else 3)].setdefault('k', []).append((x, t))
        # simpler: pair consecutive sku/domain by y and column group
        items = sorted(pg['texts'], key=lambda a: (-a[1], a[0]))
        for i, (x, y, t) in enumerate(items):
            if re.fullmatch(r'PTX-[A-Z]\d{3}', t):
                dom = [u for (x2, y2, u) in items if abs(y2 - y) < 0.6 and 0 < x2 - x < 90]
                if dom: src[t] = dom[0]
print('sources', len(src))
def parse(c):
    ls = [l.replace('\\(', '(').replace('\\)', ')') for l in c['lines']]
    pn = ''
    if ls and ls[0] != 'no part no. in list':
        pn = ls[0]
    ls = [l for l in ls[1:] if not l.startswith('was ') and l != 'corrected'] if ls else []
    if c['lines'] and c['lines'][0] == 'no part no. in list': pass
    name = ' '.join(ls).strip()
    return pn, name
parts = []
for c in sorted(cards, key=lambda c: c['sku']):
    pn, name = parse(c)
    parts.append({'sku': c['sku'], 'name': name, 'part_number': pn, 'register_column': c['sku'][4], 'photo_basis': c['photo_basis'], 'source': src.get(c['sku'], '')})
json.dump(parts, open(os.path.join(outdir, 'parts.json'), 'w'), indent=1)



