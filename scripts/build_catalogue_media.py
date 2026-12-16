"""
Load the photos from the illustrated parts catalogue PDF into the system.

    python scripts/extract_catalogue_pdf.py <catalogue.pdf> <workdir>
    python scripts/build_catalogue_media.py <workdir>

Does three things, all idempotent (safe to re-run):
  1. Normalises every usable catalogue photo to a square 480px JPEG in
     frontend/public/parts/catalogue/<sku>.jpg and puts it first in that part's gallery.
  2. Fills in the parts missing from part_media.json (artwork, description, purpose).
  3. Gives parts the register could not classify a purpose written for that part,
     instead of the generic wording.

Photos that are not the part (a whole press, a person, a screenshot, a PDF page, a
collage) are NOT used: those parts either borrow the good photo of a near-identical
part (REUSE) or keep the existing type photo / render (NONE). Reused photos are
labelled "representative" in the alt text so nobody mistakes them for the exact item.
"""
import importlib.util
import json
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MEDIA_JSON = ROOT / "backend" / "app" / "scripts" / "part_media.json"
CAT_DIR = ROOT / "frontend" / "public" / "parts" / "catalogue"

spec = importlib.util.spec_from_file_location("gen", ROOT / "scripts" / "generate_part_media.py")
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

# target letter+number -> source letter+number whose photo shows the same kind of part
REUSE = {
    "B006": "B007", "B010": "B007", "B015": "B014", "C014": "C016", "C018": "D001", "C021": "C015",
    "F007": "F005", "F013": "F010", "F015": "F014", "F016": "F019", "F017": "F019", "F018": "F019",
    "G016": "G007", "H004": "H003", "I006": "I008", "J007": "J006", "J011": "J010", "K006": "K005",
    "N004": "C016", "N035": "M009", "N057": "Y006", "N063": "N062", "N066": "Y010", "N067": "Y010",
    "N068": "Y010", "N069": "Y010", "N112": "N089", "N218": "N215", "P005": "N215", "R012": "I014",
    "W017": "W021", "Y011": "Y010", "Y013": "Y012", "Y014": "Y010", "Y016": "Y018", "Y017": "Z009",
    "Z006": "Z005", "W004": "W003", "N030": "N031", "N032": "N031", "Z010": "Z011", "Z012": "Z011",
}
# the supplier photo is unusable (whole press, person, screenshot, wrong item): keep what the system has
NONE = {
    "A028", "G006", "H001", "I003", "I018", "I022", "I027", "J004", "K012", "K014", "L008", "L010",
    "L011", "L012", "L013", "L019", "L020", "N010", "N023", "N039", "N060", "N084", "N104", "N213",
    "N216", "O001", "O002", "P011", "Q004", "U001", "V002", "W024", "X005", "X006", "Y001", "Y002", "Y003",
}
# confirmed by the catalogue's own "corrections applied" page
PART_FIXES = {"PTX-C017": ("L2006.029", "L2.006.029"), "PTX-G002": ("00.780.232", "00.780.2321")}

# ── purpose text for parts the generic classifier cannot describe ──────────
# (pattern on the register name) -> (render kind, title, what it does, tags, certain)
# certain=False adds a "confirm against the old part" sentence: the register name alone
# does not prove the exact use, and the system must not state a guess as fact.
C = []
def custom(pat, kind, title, why, tags, certain=True):
    C.append((re.compile(pat, re.I), kind, title, why, tags, certain))

custom(r"shear bolt|knife bolt", "screw", "Cutter knife bolt",
       "Clamps the cutting knife to its holder on a guillotine paper cutter. A damaged head or thread lets the knife shift, so replace it with a bolt of the same length and thread.", ["bolt", "cutter", "polar", "wohlenberg"])
custom(r"^sheet smoother", "wedge", "Sheet smoother",
       "Flexible plate that rests lightly on the sheet to keep it flat as it travels, so it does not buckle or wave on the feed table.", ["sheet smoother", "feeder"])
custom(r"dampening support|^vibrator$", "clamp", "Dampening roller support block",
       "Holder block that carries the end of a dampening or vibrator roller on its bearing. Worn blocks let the roller wobble, giving uneven water film.", ["dampening", "support"], False)
custom(r"separating lead", "divider", "Sheet separator leaf",
       "Thin spring-steel leaf on the feeder that slips between the top sheet and the next to keep sheets apart, preventing double feeds.", ["separator", "feeder", "wear part"])
custom(r"^printing sheet", "sheet", "Printing sheet",
       "Listed only as 'Printing Sheet' in the register. It is a flat sheet item for the press room.", ["sheet"], False)
custom(r"punching pliers", "spanner", "Punching pliers (hand tool)",
       "Hand pliers that punch a small chip or hole, used by the press crew as a workshop tool.", ["tool", "pliers"], False)
custom(r"^gasket", "ring", "Gasket",
       "Flat seal fitted between two faces to stop air, oil or ink leaking. Replace whenever the joint is opened.", ["gasket", "seal"], False)
custom(r"ball cage", "bearing", "Ball cage",
       "Retainer that keeps the balls of a linear or ball bush evenly spaced so the shaft slides smoothly. A damaged cage causes stiffness and play.", ["bearing", "cage"])
custom(r"impression spools", "shaft", "Impression spool",
       "Spool-type part of the XL105 impression/transfer area. Named only as 'spools' in the register.", ["xl105", "spool"], False)
custom(r"suction retainer", "clamp", "Feed suction retainer",
       "Holds the suction sucker head in position on the feeder so vacuum is applied exactly where the sheet is lifted.", ["feeder", "suction", "retainer"])
custom(r"^spacers?$", "ring", "Spacer",
       "Spacer washers that keep parts a fixed distance apart on a shaft or screw, setting clearance and alignment.", ["spacer"], False)
custom(r"guide piece", "clamp", "Guide piece",
       "Guide block that keeps a moving press part running in a straight, repeatable path. Wear shows as play or uneven movement.", ["guide", "wear part"])
custom(r"^shim$", "ring", "Shim",
       "Thin spacer plate used to set height or clearance of a press part precisely. Keep the same thickness when replacing.", ["shim"], False)
custom(r"^lamella$", "wedge", "Lamella",
       "Thin slat or leaf (lamella) part. The register gives no further detail.", ["lamella"], False)
custom(r"cover plate", "bar", "Pull rail cover plate",
       "Cover plate that protects the pull-guide rail (sheet side-register) from dirt and ink and keeps the sheet edge running smoothly.", ["cover", "rail"])
custom(r"^festo \d", "valve", "Festo pneumatic valve",
       "Festo-brand pneumatic valve that switches air to a press function. Match the part number exactly.", ["valve", "festo", "pneumatics"])
custom(r"^feeder stop", "valve", "Feeder stop valve unit",
       "Pneumatic valve unit named 'feeder stop' in the register: it switches air to stop or release a feeder function. The same base number M2.184.1071 is listed as a vibrator valve, so match the full number.", ["valve", "feeder", "pneumatics"], False)
custom(r"wash tank filler", "filter", "Wash-up tank filter",
       "Small inline filter that keeps dirt out of the wash-up (washing) liquid line, protecting the pump and spray nozzles.", ["filter", "wash-up"], False)
custom(r"^part d8251a", "bulb", "Electronic chip (D8251A)",
       "Integrated circuit marked D8251A. The 8251A is a serial-communication (USART) chip, so this is an electronic board component. Confirm the board it belongs to before ordering.", ["electronics", "chip"], False)
custom(r"grease gun", "spanner", "Grease gun",
       "Hand grease gun for lubricating the press's grease points. Regular greasing extends the life of bearings and cam followers.", ["tool", "lubrication"])
custom(r"threaded bolt", "screw", "Threaded bolt",
       "Fixing or adjusting bolt. The register gives no size or machine, so match by thread and length from the old bolt.", ["bolt"], False)
custom(r"repair kit", "ring", "Valve seal / repair kit",
       "Kit of seals and rings that restores the control valves M2.184.1111, M2.184.1121 and M2.184.1131 after air leaks, without replacing the whole valve.", ["seal", "repair kit", "valve"])
custom(r"^martini$", "clamp", "Muller Martini part",
       "Listed only as 'Martini'. A block-type part for Muller Martini binding equipment.", ["muller martini"], False)
custom(r"left and right accessories", "bar", "Left/right accessory pair",
       "Left and right accessory strips sold as a pair, in the same family as the worm-screw gear pins L2.030.428/04.", ["accessory", "pair"], False)
custom(r"^black plate", "sheet", "Black plate for SM52",
       "Black plate listed for the SM52, in the same G2.015.4xx number family as the plate sponges.", ["plate", "sm52"], False)
custom(r"^kord", "clamp", "Cast lever arm",
       "Cast metal lever (arm) listed for KORD 64 / MO presses; it transfers the movement of a cam to the part it drives.", ["lever", "kord", "mo"], False)
custom(r"connector fitting", "tube", "Push-in air tube fitting",
       "Push-in fitting that joins or branches polyurethane air hose without tools: PU = straight union, PG = reducer union, T = tee, L = elbow. The size is the hose outside diameter. Push the hose in until it clicks and press the ring to release.", ["fitting", "pneumatics", "air hose"])
custom(r"pressure gun", "spanner", "Pressure gun",
       "Hand pressure gun (air blow or pressure gun) used by the crew. The register does not say if it is for air or grease.", ["tool"], False)
custom(r"quick coupler", "coupling", "Quick coupler",
       "Quick-release connector for air lines: connects and disconnects a hose or tool instantly without tools.", ["coupler", "pneumatics"])
custom(r"aerotape", "tape", "Aero tape",
       "Listed only as 'Aerotapes'. A tape item for press use.", ["tape"], False)
custom(r"allen key", "spanner", "Allen (hex) key",
       "Hex key for the socket-head screws on press covers, clamps and bearings. A basic crew tool.", ["tool", "hex key"])
custom(r"^fan 24v", "motor", "24 V cooling fan",
       "24 V DC fan that blows air through an electrical cabinet or drive to keep it cool. A stopped fan causes overheating and drive faults.", ["fan", "cooling", "electrical"])
custom(r"brake disc|brake pad", "ring", "Brake disc / pad",
       "Friction disc of the press drive brake. Presses stop quickly and hold on the brake, so a worn disc shows as long stopping time or slipping; replace as a set.", ["brake", "wear part"])
custom(r"qm stoppers", "clamp", "QM stopper",
       "Stop (stopper) for a QM press; it limits the travel of a moving part. Named only by press model in the register.", ["stopper", "qm"], False)
custom(r"front gauge", "clamp", "Front gauge",
       "Front gauge (front lay) that stops the sheet at the front of the feed table so every sheet is positioned the same before printing; the spring tongue holds the sheet edge.", ["gauge", "front lay", "sm74"])
custom(r"super blue net", "filter", "Blue net",
       "Blue net item listed as 'Super Blue Net'. The register does not state its use.", ["net"], False)
custom(r"scooping knives", "blade", "Scooping knives",
       "Knives sold as a set of three. The register gives no machine or use.", ["knife"], False)
custom(r"drive band", "belt", "Spray unit drive band",
       "Drive band that turns the powder-spray unit (Weko) so it dusts the sheets evenly in the delivery. A worn band slips and the spray becomes uneven.", ["belt", "weko", "spray"])
custom(r"delivery stopper", "clamp", "Delivery stopper",
       "Stopper at the delivery that squares up the sheets as they drop onto the pile.", ["delivery", "stopper"])
custom(r"build level", "clamp", "Build level",
       "Listed only as 'Build Level SBB/SBG'. A levelling part named by machine code.", ["level"], False)
custom(r"unnamed part|unspecified part", "generic", "Unidentified part",
       "The register has no name for this line. Identify it from the old part before ordering.", ["unidentified"], False)

custom(r"main motor toothed belt", "belt", "Main drive toothed belt",
       "Toothed belt that carries drive from the main motor to the press. A cracked, stretched or worn belt slips, causes register errors or snaps and stops the press.", ["belt", "drive", "wear part"])
custom(r"^pulley belt", "belt", "Pulley drive belt",
       "Belt that runs over pulleys to pass drive to a unit of the press. Replace when it cracks, glazes or stretches and starts to slip.", ["belt", "drive", "wear part"])
custom(r"velcro", "tape", "Hook-and-loop (Velcro) tape",
       "Self-adhesive hook-and-loop tape, supplied in male and female sides, used to fasten covers and pads so they can be removed and refitted.", ["velcro", "tape"])
custom(r"^needles with hooks", "pin", "Hooked needles",
       "Hooked needles listed with the carbon-vane and brush-wheel items. The register gives the length only (48 mm).", ["needle"], False)
custom(r"stitch head", "hook", "Stitching head order hook / claw",
       "Hook (claw) part for a saddle-stitching head, listed as 'Holner stitch head 52/8'. It belongs to binding equipment, not the printing unit.", ["stitching", "binding"], False)
custom(r"slowdown ring", "sheet", "Slowdown ring sheets",
       "Ring-shaped sheets listed for GTO/MO presses and SM52. The register does not state their function.", ["sheet", "gto", "mo"], False)
HEDGE = " The register name is short: confirm the exact use against the old part before ordering."


def match_custom(name):
    for pat, kind, title, why, tags, certain in C:
        if pat.search(name):
            return kind, title, why, tags, certain
    return None


def square(src: Path, dst: Path):
    im = Image.open(src).convert("RGB")
    # Background colour = median of the four corners, so tinted backgrounds
    # (peach, green) are padded with themselves rather than white bands.
    cs = [im.getpixel(p) for p in ((0, 0), (im.width - 1, 0), (0, im.height - 1), (im.width - 1, im.height - 1))]
    bg = tuple(sorted(c[i] for c in cs)[1] for i in range(3))
    # Crop the empty margin around the part so thin parts (blades etc.) fill
    # the frame; keep 8% breathing room and skip if the crop looks wrong.
    from PIL import ImageChops
    diff = ImageChops.difference(im, Image.new("RGB", im.size, bg)).convert("L").point(lambda v: 255 if v > 28 else 0)
    box = diff.getbbox()
    if box:
        bw, bh = box[2] - box[0], box[3] - box[1]
        if bw * bh >= 0.15 * im.width * im.height or max(bw / im.width, bh / im.height) >= 0.15:
            mx, my = round(bw * 0.08) + 4, round(bh * 0.08) + 4
            im = im.crop((max(0, box[0] - mx), max(0, box[1] - my), min(im.width, box[2] + mx), min(im.height, box[3] + my)))
    side = 560
    scale = min(side / im.width, side / im.height)
    w, h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    im = im.resize((w, h), Image.LANCZOS)
    canvas = Image.new("RGB", (side, side), bg)
    canvas.paste(im, ((side - w) // 2, (side - h) // 2))
    canvas.save(dst, "JPEG", quality=88, optimize=True)


def sku_key(sku):  # PTX-A001 -> A001
    return sku.split("-", 1)[1]


def description_for(name, part_no, kind, col, why_override=None, title_override=None, certain=True):
    machines = gen.machine_tags(name)
    title, why, tags = gen.TYPE_COPY[kind]
    if title_override:
        title, why = title_override, why_override
    if title.lower() in name.lower():
        bits = [f"{name} for offset printing presses."]
    else:
        bits = [f"{name} — {title[0].lower() + title[1:]} for offset printing presses."]
    bits.extend(gen._spec_bits(name))
    if machines:
        bits.append("Used on / listed for: " + ", ".join(machines) + ".")
    bits.append(why + ("" if certain else HEDGE))
    if part_no:
        bits.append(f"Quote part number {part_no} when ordering or comparing with a supplier's catalogue.")
    else:
        bits.append("This register line has no manufacturer part number — match by size/description and photo before ordering.")
    return " ".join(bits), title, sorted(set(tags + [t.lower() for t in machines]))


def main():
    work = Path(sys.argv[1])
    parts = json.loads((work / "parts.json").read_text(encoding="utf-8"))
    media = json.loads(MEDIA_JSON.read_text(encoding="utf-8"))
    CAT_DIR.mkdir(parents=True, exist_ok=True)
    out = gen.OUT_DIR
    by_sku = {p["sku"]: p for p in parts}
    stats = dict(own=0, reuse=0, none=0, new_entries=0, custom=0)

    for p in parts:
        sku, name, part_no, col = p["sku"], p["name"], p["part_number"] or "", p["register_column"]
        slug = sku.lower()
        cm = match_custom(name)
        kind = cm[0] if cm else gen.detect(name)
        accent = gen.CATEGORY_ACCENT.get(col, gen.DEFAULT_ACCENT)
        seed = sum(ord(ch) * (i + 1) for i, ch in enumerate(slug)) % 10_000

        # 1. a part the media file has never seen: generate the full entry like generate_part_media.py does
        if sku not in media:
            (out / f"{slug}-render.svg").write_text(gen.render_svg(kind, name, part_no, accent, seed, sku), encoding="utf-8")
            (out / f"{slug}-blueprint.svg").write_text(gen.blueprint_svg(kind, name, part_no, accent, seed, sku), encoding="utf-8")
            images = [
                {"url": f"/parts/{slug}-render.svg", "alt": f"{name} — studio render"},
                {"url": f"/parts/{slug}-blueprint.svg", "alt": f"{name} — technical view"},
            ]
            thumb = f"/parts/{slug}-render.svg"
            pk = gen.PHOTO_FALLBACK.get(kind, kind)
            if pk in gen.PHOTO_CREDITS:
                c = gen.PHOTO_CREDITS[pk]
                images.insert(0, {"url": f"/parts/photos/{pk}.jpg",
                                  "alt": f"{name} — representative photo ({c['license']}, {c['artist'] or 'Wikimedia Commons'})",
                                  "credit_url": c.get("page")})
                thumb = f"/parts/photos/{pk}.jpg"
            media[sku] = {"thumbnail_url": thumb, "images": images, "description": "", "short_description": "",
                          "functionality": "", "tags": []}
            stats["new_entries"] += 1
            fresh = True
        else:
            fresh = False
        m = media[sku]

        # 2. wording. Custom purpose text where the classifier has nothing, generic otherwise.
        if cm:
            kind_c, title, why, tags, certain = cm
            desc, short_title, tg = description_for(name, part_no, kind_c if kind_c in gen.TYPE_COPY else "generic", col, why, title, certain)
            m["description"] = desc
            m["short_description"] = title + (f" · {part_no}" if part_no else "")
            m["functionality"] = why + ("" if certain else HEDGE)
            m["tags"] = sorted(set(tags + [t.lower() for t in gen.machine_tags(name)]))
            stats["custom"] += 1
        elif fresh:
            desc, short_title, tg = gen.build_description(name, part_no, kind, col, gen.machine_tags(name))
            tagline, functionality = gen.build_functionality(name, kind, gen.machine_tags(name))
            m.update(description=desc, short_description=tagline, functionality=functionality, tags=tg)

        # 3. the photo
        key = sku_key(sku)
        src_key = REUSE.get(key)
        photo_sku = None
        if key in NONE:
            stats["none"] += 1
        elif src_key:
            photo_sku, basis = f"PTX-{src_key}", "rep"
            stats["reuse"] += 1
        else:
            photo_sku, basis = sku, ("exact" if p["photo_basis"] == "part no. matched" else "rep")
            stats["own"] += 1
        # drop any earlier catalogue photo so re-runs never stack duplicates
        rest = [i for i in m["images"] if not i["url"].startswith("/parts/catalogue/")]
        if photo_sku:
            src_file = work / "jpg" / f"{photo_sku}.jpg"
            square(src_file, CAT_DIR / f"{slug}.jpg")
            site = by_sku[photo_sku]["source"] or "a supplier listing"
            alt = (f"{name} — photo from {site}, matched on this part number" if basis == "exact"
                   else f"{name} — representative photo of this type of part (from {site}); the exact item may differ in finish or size")
            shot = {"url": f"/parts/catalogue/{slug}.jpg", "alt": alt, "credit_url": f"https://{site}" if "." in site else None}
            if not shot["credit_url"]:
                del shot["credit_url"]
            exact_first = rest and rest[0]["url"].startswith("/parts/real/")
            m["images"] = ([rest[0], shot] + rest[1:]) if exact_first else ([shot] + rest)
            m["thumbnail_url"] = rest[0]["url"] if exact_first else shot["url"]
        else:
            m["images"] = rest

        if sku in PART_FIXES:
            m["part_number_fix"] = {"from": PART_FIXES[sku][0], "to": PART_FIXES[sku][1]}

    # every SKU must end with a usable picture
    for p in parts:
        m = media[p["sku"]]
        assert m["thumbnail_url"] and m["images"], p["sku"]
    MEDIA_JSON.write_text(json.dumps(media, indent=1, ensure_ascii=False), encoding="utf-8")
    print(len(media), "entries;", stats)


if __name__ == "__main__":
    main()


