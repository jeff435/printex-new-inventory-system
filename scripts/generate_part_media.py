#!/usr/bin/env python3
"""Generate product artwork + copy for every part in backend/app/scripts/printex_parts.json
(or, with --from-db-json, a dump of the live catalogue).

Outputs
  frontend/public/parts/<slug>-render.svg      shaded "studio render", gently animated
  frontend/public/parts/<slug>-blueprint.svg   technical line drawing with callouts
  backend/app/scripts/part_media.json          {slug: {thumbnail_url, images[], description,
                                                short_description, tags[]}}

The backend applies part_media.json to the database (app.scripts.apply_part_media), so a fresh
database gets the same artwork. Pure standard library — no pip installs needed.

These are ILLUSTRATIONS keyed off the part's type, not photographs of the exact stocked item.
Staff can replace any of them with a real photo from the product edit form.
"""
import json
import math
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "frontend" / "public" / "parts"
MEDIA_JSON = ROOT / "backend" / "app" / "scripts" / "part_media.json"

# Real photographs (openly licensed, from Wikimedia Commons) live in parts/photos/<kind>.jpg
# with their licence + author recorded in credits.json (written by scripts/fetch_part_photos.py).
PHOTOS_DIR = OUT_DIR / "photos"
_credits_file = PHOTOS_DIR / "credits.json"
PHOTO_CREDITS = json.loads(_credits_file.read_text(encoding="utf-8")) if _credits_file.exists() else {}
# Part types that have no photo of their own borrow a closely related one.
PHOTO_FALLBACK = {"diaphragm": "bellows", "cam": "bearing", "shaft": "spindle"}

# ── part-type detection ──────────────────────────────────────────────────────
RULES = [
    ("divider", r"separator|divider"),
    ("sheet", r"barred|anti marking|brake pad|carbon sheets|knurling board"),
    ("blade", r"carbon vanes"),
    ("bar", r"feeler gauge"),
    ("belt", r"chain"),
    ("button", r"knob"),
    ("screw", r"bolt"),
    ("sensor", r"motherboard"),
    ("sucker", r"suction plates"),
    ("motor", r"\bmotor"),
    ("sensor", r"sensor"),
    ("switch", r"limit switch"),
    ("bulb", r"bulb|\blamp\b|\blens\b|magnifier"),
    ("button", r"button|potentiometer"),
    ("blade", r"\bblades?\b"),
    ("nozzle", r"nozzle"),
    ("spanner", r"spanner|wrench"),
    ("bar", r"cutting stick|\bruler\b|spring gauge"),
    ("wedge", r"wedge"),
    ("sponge", r"sponge"),
    ("spring", r"sucker spring"),          # a spring for the sucker, not the sucker itself
    ("spindle", r"sucker rod"),
    ("sucker", r"sucker|block cups|cup suckers|cap sucker"),
    ("bellows", r"bellows"),
    ("diaphragm", r"diaphragm clips"),  # clip first
    ("diaphragm", r"diaphragm"),
    ("valve", r"valve"),
    ("cylinder", r"pneumatic cylinder"),
    ("piston", r"piston"),
    ("tube", r"airbag|tube"),
    ("gripper_drum", r"gripper drum"),
    ("gripper", r"gripper|grippers"),
    ("spring", r"spring"),
    ("cam", r"cam follower"),
    ("bearing", r"bearing"),
    ("worm", r"worm"),
    ("gear", r"gear"),
    ("wheel", r"friction wheel"),
    ("divider", r"ink divider"),
    ("coupling", r"coupling"),
    ("hook", r"hook"),
    ("screw", r"screw"),
    ("pin", r"\bpins?\b|tapered pin|guide pin"),
    ("spindle", r"spindle|rod"),
    ("cylinder", r"hickey remover"),
    ("wheel", r"pulley|swash plate"),
    ("shaft", r"shaft|journal|roller"),
    ("belt", r"endless|\bbelt"),
    ("ring", r"bushing|washer|\bseals?\b|backring|\bring\b"),
    ("latch", r"\block|latch"),
    ("clamp", r"clamp"),
    ("brush", r"brush"),
    ("box", r"numbering box"),
    ("tape", r"\btape"),
    ("film", r"\bfilm|\bfoil|ink duct"),
    ("sheet", r"underlay|packing|packaging sheet|blanket|jacket|base cover|cloth|matrix"),
    ("filter", r"filter|fume mop|\bmop\b"),
    ("bag", r"\bsack|\bbags?\b"),
    ("technotrans", r"technotrans"),
]

TYPE_COPY = {
    "valve": ("Pneumatic / solenoid valve",
              "Directs compressed air or vacuum to the press's feeder, delivery and pile functions. A failing valve shows up as weak suction, sluggish sheet separation or air leaks.",
              ["valve", "pneumatics", "vacuum"]),
    "cylinder": ("Pneumatic cylinder",
                 "Converts compressed air into linear motion for plate clamps, feeder heads and pile positioning. Check seals and rod for scoring when replacing.",
                 ["cylinder", "pneumatics"]),
    "piston": ("Piston",
               "Moving element inside a pneumatic or hydraulic cylinder. Wear shows as air bypass, slow strokes or jerky motion.",
               ["piston", "pneumatics"]),
    "sucker": ("Rubber sucker / suction cup",
               "Lifts and separates sheets at the feeder using vacuum. Hardened or cracked rubber loses grip and causes misfeeds and double sheets, so suckers are a regular wear item.",
               ["sucker", "feeder", "wear part"]),
    "gripper": ("Sheet gripper",
                "Clamps the leading edge of the sheet as it travels through the press. Worn pads or bent fingers cause register problems and sheet drop-outs.",
                ["gripper", "sheet transfer", "wear part"]),
    "gripper_drum": ("Gripper drum",
                     "Carries a row of grippers that pass the sheet between cylinders. Keep faces clean and pads true for consistent register.",
                     ["gripper", "sheet transfer"]),
    "spring": ("Press spring",
               "Returns, tensions or loads a moving linkage. Springs fatigue gradually — replace in pairs or sets so that tension stays even across the press.",
               ["spring", "linkage"]),
    "cam": ("Cam follower (roller)",
            "Rolls on a cam track to translate rotation into precise motion for gripper and swing-arm timing. A rough or noisy follower should be replaced before it damages the cam.",
            ["cam follower", "bearing", "timing"]),
    "bearing": ("Bearing",
                "Supports rotating shafts with low friction. Replace on noise, play or heat — check the shaft journal at the same time.",
                ["bearing", "rotation"]),
    "gear": ("Gear",
             "Transmits drive between shafts and keeps cylinders in register. Inspect tooth wear and backlash when fitting.",
             ["gear", "drive"]),
    "worm": ("Worm gear",
             "Provides high-ratio, self-locking adjustment — typically for fine-tuning positions on the feeder and delivery.",
             ["gear", "adjustment"]),
    "wheel": ("Friction wheel",
              "Drives or guides sheets and webs by surface friction. The tyre glazes with use; replace when grip is lost.",
              ["wheel", "wear part"]),
    "bellows": ("Bellows",
                "Flexible air-tight sleeve used in the pneumatic pile and suction systems. Cracks and pinholes cause vacuum loss.",
                ["bellows", "pneumatics", "wear part"]),
    "diaphragm": ("Diaphragm",
                  "Flexible membrane that seals and actuates the autoplate and air systems. Replace when stiff, torn or no longer holding pressure.",
                  ["diaphragm", "pneumatics", "wear part"]),
    "divider": ("Ink divider",
                "Splits the ink film across the inking unit's rollers for even ink distribution. Keep the edge clean and undamaged.",
                ["ink", "inking unit"]),
    "coupling": ("Shaft coupling",
                 "Joins two shafts while carrying torque. Check set screws and the hub bore on installation.",
                 ["coupling", "drive"]),
    "hook": ("Blanket hook",
             "Anchors the printing blanket to the cylinder bar. Used with tension tools for even blanket mounting.",
             ["blanket", "cylinder"]),
    "screw": ("Screw",
              "Fastens and locks press assemblies. Use the correct thread, length and torque when refitting.",
              ["screw", "fastener"]),
    "pin": ("Locating pin",
            "Locates and aligns press components or guides sheets and rulers. Replace when bent, burred or worn.",
            ["pin", "alignment"]),
    "spindle": ("Spindle / adjusting rod",
                "Threaded shaft used to adjust positions on the feeder, delivery and register systems.",
                ["spindle", "adjustment"]),
    "tube": ("Airbag tube",
             "Inflatable tube that clamps printing plates in place. Replace if it no longer holds air.",
             ["tube", "plate clamp", "pneumatics"]),
    "sponge": ("Sponge",
               "Absorbent pad used in the dampening and washing systems. Replace when compressed or contaminated.",
               ["sponge", "dampening", "wear part"]),
    "technotrans": ("Technotrans unit part",
                    "Spare for Technotrans dampening / cooling equipment. Confirm the model before ordering.",
                    ["technotrans", "dampening"]),
    "motor": ("Motor", "Small electric motor that drives an adjustment in the press — for example the ink zone (ink key) motors that set how much ink each zone carries. A failing motor sticks, runs noisily or stops responding.", ["motor", "ink zone"]),
    "sensor": ("Sensor", "Detects sheets, positions or water level and signals the press control. A dirty, damaged or failed sensor causes false sheet-missing alarms, stops or mis-registration.", ["sensor", "electronics"]),
    "switch": ("Limit switch", "Switches a circuit when a moving part reaches the end of its travel, so the press stops or changes action at the right position.", ["switch", "electrics"]),
    "button": ("Push button / control", "Operator control on the press console: start, stop, jog and function buttons, plus potentiometers for settings. Replace when worn, sticking or no longer making contact.", ["button", "controls"]),
    "bulb": ("Bulb / lamp", "Indicator or inspection lamp on the press console and lamp boards. Replace failed bulbs promptly so warnings and sheet-inspection lighting stay visible.", ["lamp", "electrics"]),
    "blade": ("Blade", "Toothed or straight blade used for cutting, scraping or doctoring on the press and its accessories. Check the tooth count or width before ordering — blades look alike but are not interchangeable.", ["blade", "wear part"]),
    "nozzle": ("Nozzle", "Air or suction nozzle that directs vacuum or blown air on the feeder, delivery or hickey-removal system. Blocked or cracked nozzles give weak lift or uneven air.", ["nozzle", "pneumatics", "wear part"]),
    "spanner": ("Spanner / setting tool", "Special spanner or wrench for press settings such as plate mounting and clamp adjustment.", ["tool", "spanner"]),
    "bar": ("Bar / stick / ruler", "Straight bar-type part: cutting sticks (the soft strip the cutting knife works against), steel rulers and gauges. Replace when grooved or bent.", ["bar", "cutting"]),
    "wedge": ("Paper wedge", "Small wedge that sets or supports the paper pile or sheet edge. Replace when chipped or deformed.", ["wedge", "feeder"]),
    "shaft": ("Roller / shaft / journal", "Rotating roller, shaft or journal in the dampening, inking or drive system. Look for grooves, flats or play in the bearing seats when replacing.", ["roller", "shaft"]),
    "belt": ("Belt", "Endless belt or timing belt that carries sheets or transmits drive. Replace on cracks, stretch or glazing.", ["belt", "drive"]),
    "ring": ("Ring / washer / seal", "Washer, bushing, ring or seal that spaces, locks or seals an assembly. Replace whenever the assembly is opened.", ["washer", "seal"]),
    "latch": ("Latch / lock", "Locks a guard, lever or cover in position. Replace when it no longer holds or catches.", ["latch", "lock"]),
    "clamp": ("Plate clamp", "Clamps the printing plate to the plate cylinder. A worn clamp lets the plate slip or sit unevenly during make-ready.", ["plate clamp", "plate"]),
    "brush": ("Brush", "Cleaning or feeding brush on the press or sander. Replace when the bristles are worn short or splayed.", ["brush", "wear part"]),
    "box": ("Numbering box", "Numbering unit that prints consecutive numbers on the sheet (GTO). Straight and convex versions are not interchangeable.", ["numbering", "gto"]),
    "tape": ("Tape", "Adhesive or insulating tape used in press upkeep, packing and make-ready.", ["tape", "consumable"]),
    "film": ("Film / foil", "Protective film or ink-duct foil that keeps the ink duct and rollers clean and speeds up ink changes. Consumable — ordered by the box.", ["film", "foil", "consumable"]),
    "sheet": ("Blanket / jacket / underlay", "Packing and cover material: printing blankets, impression and transfer jackets, underlay, cloths and matrix strips. Size and thickness must match the press and cylinder — check the dimensions before ordering.", ["blanket", "packing", "consumable"]),
    "filter": ("Filter", "Air, compressor or fume filter pad. A clogged filter cuts air or suction performance; replace on schedule.", ["filter", "wear part"]),
    "bag": ("Bag / sack", "Bag or sack used with the dampening and filtering units. Check the size before ordering.", ["bag", "consumable"]),
    "generic": ("Printing-press spare part",
                "Genuine-pattern spare for offset printing presses. Match the part number before ordering.",
                ["spare part"]),
}

CATEGORY_ACCENT = {
    "A": "#ff5a1f", "B": "#2563eb", "C": "#0d9488", "D": "#7c3aed", "E": "#d97706", "F": "#db2777",
    "G": "#0891b2", "H": "#16a34a", "I": "#ca8a04", "U": "#9333ea", "V": "#ea580c", "W": "#0284c7",
    "X": "#e11d48", "Y": "#4f46e5", "Z": "#059669",
}
DEFAULT_ACCENT = "#ff5a1f"


def detect(name: str) -> str:
    n = name.lower()
    for kind, pat in RULES:
        if re.search(pat, n):
            return kind
    return "generic"


def machine_tags(name: str):
    models = re.findall(r"\b(SM\s?52|SM\s?74|SM\s?102|CD\s?74|CD\s?102|XL\s?105|PM\s?52|PM\s?74|GTO|MO|CPH|CPI|MBO|Muller Martini)\b", name, re.I)
    return sorted({m.upper().replace(" ", "") if m.upper() not in ("MULLER MARTINI",) else "Muller Martini" for m in models})


# ── drawing primitives ───────────────────────────────────────────────────────
class Pen:
    """Switches between a shaded 'render' look and a thin-line 'blueprint' look."""

    def __init__(self, mode):
        self.bp = mode == "blueprint"

    def f(self, grad, stroke="#2a2d33", sw=1.5):
        if self.bp:
            return f'fill="none" stroke="#7dd3fc" stroke-width="2" stroke-linejoin="round"'
        return f'fill="url(#{grad})" stroke="{stroke}" stroke-opacity=".35" stroke-width="{sw}"'

    def line(self, opacity=None, color=None, sw=2, extra=""):
        col = "#7dd3fc" if self.bp else (color or "#9aa0a8")
        op = f' opacity="{opacity}"' if opacity is not None else ""
        return f'stroke="{col}" stroke-width="{sw}" fill="none"{op} {extra}'


def rr(p, x, y, w, h, r, grad="metal"):
    return f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{r}" {p.f(grad)}/>'


def ell(p, cx, cy, rx, ry, grad="metal"):
    return f'<ellipse cx="{cx:.1f}" cy="{cy:.1f}" rx="{rx:.1f}" ry="{ry:.1f}" {p.f(grad)}/>'


def circ(p, cx, cy, r, grad="metal"):
    return f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" {p.f(grad)}/>'


def path(p, d, grad="metal"):
    return f'<path d="{d}" {p.f(grad)}/>'


def gear_path(cx, cy, r_out, r_in, teeth):
    pts = []
    for i in range(teeth):
        a = 2 * math.pi * i / teeth
        step = 2 * math.pi / teeth
        for frac, rad in ((0.0, r_in), (0.2, r_out), (0.5, r_out), (0.7, r_in)):
            ang = a + frac * step
            pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    return "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts) + " Z"


# ── part drawings (all centred on 300,290) ───────────────────────────────────

def d_valve(p, r):
    o = []
    o.append(rr(p, 150, 262, 300, 84, 14, "metal"))
    o.append(rr(p, 112, 284, 40, 40, 6, "metal"))
    o.append(rr(p, 448, 284, 40, 40, 6, "metal"))
    o.append(rr(p, 214, 186, 120, 80, 10, "dark"))
    o.append(rr(p, 214, 214, 120, 14, 0, "accent"))
    o.append(rr(p, 262, 166, 24, 22, 4, "metal"))
    for i, x in enumerate((236, 296, 356)):
        o.append(rr(p, x, 346, 28, 26, 6, "metal"))
    o.append(ell(p, 450, 304, 8, 14, "dark"))
    o.append(ell(p, 150, 304, 8, 14, "dark"))
    return "".join(o)


def d_cylinder(p, r):
    o = [rr(p, 120, 240, 300, 104, 10, "metal"),
         rr(p, 96, 232, 40, 120, 8, "accent"),
         rr(p, 404, 232, 40, 120, 8, "accent"),
         rr(p, 444, 281, 110, 22, 6, "chrome"),
         rr(p, 160, 214, 26, 28, 4, "dark"),
         rr(p, 354, 214, 26, 28, 4, "dark")]
    for x in (200, 240, 280):
        o.append(f'<line x1="{x}" y1="248" x2="{x}" y2="336" {p.line(opacity=0.45)}/>')
    return "".join(o)


def d_piston(p, r):
    o = [rr(p, 280, 130, 40, 200, 8, "chrome"),
         ell(p, 300, 400, 112, 36, "dark"),
         rr(p, 188, 340, 224, 60, 6, "metal"),
         ell(p, 300, 340, 112, 36, "metal"),
         ell(p, 300, 340, 70, 22, "dark")]
    for y in (362, 384):
        o.append(f'<ellipse cx="300" cy="{y}" rx="112" ry="34" {p.line(opacity=0.55)}/>')
    return "".join(o)


def d_sucker(p, r):
    o = [rr(p, 268, 150, 64, 70, 10, "metal"),
         rr(p, 280, 130, 40, 30, 6, "dark"),
         path(p, "M268,220 C250,290 190,320 168,372 L432,372 C410,320 350,290 332,220 Z", "rubber"),
         ell(p, 300, 372, 132, 34, "rubber"),
         ell(p, 300, 372, 96, 22, "dark")]
    for y in (258, 296, 332):
        w = 40 + (y - 220) * 0.62
        o.append(f'<path d="M{300 - w:.0f},{y} Q300,{y + 16} {300 + w:.0f},{y}" {p.line(opacity=0.4)}/>')
    return "".join(o)


def d_gripper(p, r):
    o = [path(p, "M150,330 L150,250 Q150,224 176,224 L360,224 Q392,224 408,250 L470,336 Q480,352 462,352 L440,352 L392,282 L196,282 L196,330 Z", "metal"),
         rr(p, 214, 296, 190, 22, 6, "rubber"),
         circ(p, 174, 292, 22, "dark"),
         circ(p, 174, 292, 9, "metal"),
         rr(p, 250, 188, 18, 40, 4, "chrome"),
         ell(p, 259, 188, 18, 8, "chrome")]
    return "".join(o)


def d_gripper_drum(p, r):
    o = [rr(p, 120, 230, 360, 130, 18, "metal"),
         ell(p, 120, 295, 28, 65, "dark"),
         ell(p, 480, 295, 28, 65, "metal")]
    for i in range(7):
        x = 156 + i * 46
        o.append(rr(p, x, 196, 26, 40, 5, "accent"))
        o.append(rr(p, x + 4, 188, 18, 14, 3, "rubber"))
    return "".join(o)


def d_spring(p, r):
    coils = 9
    o = []
    x0, x1 = 120, 480
    step = (x1 - x0) / coils
    for i in range(coils):
        x = x0 + i * step
        o.append(f'<path d="M{x:.0f},350 C{x + 8:.0f},210 {x + step - 8 + 14:.0f},210 {x + step + 6:.0f},350" fill="none" stroke="{"#7dd3fc" if p.bp else "#6b7078"}" stroke-width="{4 if p.bp else 20}" stroke-linecap="round"/>')
        if not p.bp:
            o.append(f'<path d="M{x + 3:.0f},340 C{x + 10:.0f},222 {x + step - 4 + 10:.0f},222 {x + step + 2:.0f},340" fill="none" stroke="#e8eaee" stroke-width="5" stroke-linecap="round" opacity=".8"/>')
    o.append(f'<path d="M{x0 - 20},350 L{x0 + 4},350" {p.line(color="#6b7078", sw=4 if p.bp else 20, extra='stroke-linecap="round"')}/>')
    return "".join(o)


def d_bearing(p, r):
    o = [circ(p, 312, 300, 150, "dark"),
         circ(p, 300, 288, 150, "metal"),
         circ(p, 300, 288, 104, "dark"),
         circ(p, 300, 288, 98, "metal")]
    for i in range(10):
        a = 2 * math.pi * i / 10
        o.append(circ(p, 300 + 124 * math.cos(a), 288 + 124 * math.sin(a), 17, "chrome"))
    o.append(circ(p, 300, 288, 52, "dark"))
    o.append(circ(p, 300, 288, 30, "bg"))
    return "".join(o)


def d_cam(p, r):
    o = [rr(p, 300, 270, 170, 40, 4, "metal"),
         rr(p, 396, 262, 18, 56, 4, "metal"),
         rr(p, 470, 276, 36, 28, 3, "dark"),
         rr(p, 160, 200, 140, 180, 28, "chrome"),
         rr(p, 180, 220, 100, 140, 18, "metal"),
         rr(p, 296, 262, 18, 56, 4, "dark")]
    for y in (244, 290, 336):
        o.append(f'<line x1="162" y1="{y}" x2="298" y2="{y}" {p.line(opacity=0.4)}/>')
    for x in range(316, 396, 10):
        o.append(f'<line x1="{x}" y1="272" x2="{x}" y2="308" {p.line(opacity=0.5)}/>')
    return "".join(o)


def d_gear(p, r):
    o = [path(p, gear_path(314, 304, 170, 142, 22), "dark"),
         path(p, gear_path(300, 290, 170, 142, 22), "metal"),
         circ(p, 300, 290, 112, "dark"),
         circ(p, 300, 290, 106, "metal"),
         circ(p, 300, 290, 56, "chrome"),
         circ(p, 300, 290, 26, "dark"),
         rr(p, 294, 258, 12, 16, 2, "dark")]
    for i in range(5):
        a = 2 * math.pi * i / 5
        o.append(circ(p, 300 + 80 * math.cos(a), 290 + 80 * math.sin(a), 14, "dark"))
    return "".join(o)


def d_worm(p, r):
    o = [rr(p, 120, 232, 360, 116, 16, "metal"),
         rr(p, 90, 276, 40, 28, 4, "chrome"),
         rr(p, 470, 276, 40, 28, 4, "chrome")]
    for x in range(140, 470, 22):
        o.append(f'<path d="M{x},234 L{x + 24},346" {p.line(opacity=0.55, color="#3b3f46", sw=7)}/>')
    return "".join(o)


def d_wheel(p, r):
    o = [circ(p, 312, 302, 150, "dark"),
         circ(p, 300, 290, 150, "rubber"),
         circ(p, 300, 290, 112, "metal"),
         circ(p, 300, 290, 40, "dark"),
         circ(p, 300, 290, 18, "chrome")]
    for i in range(6):
        a = 2 * math.pi * i / 6
        o.append(circ(p, 300 + 76 * math.cos(a), 290 + 76 * math.sin(a), 13, "dark"))
    return "".join(o)


def d_bellows(p, r):
    o = [rr(p, 226, 130, 148, 24, 6, "metal"), rr(p, 226, 428, 148, 24, 6, "metal")]
    y = 154
    for i in range(7):
        w = 98 if i % 2 == 0 else 64
        o.append(ell(p, 300, y + 22, w, 20, "rubber"))
        y += 40
    return "".join(o)


def d_diaphragm(p, r):
    o = [ell(p, 300, 330, 190, 66, "dark"),
         ell(p, 300, 306, 190, 66, "rubber"),
         ell(p, 300, 306, 140, 46, "dark"),
         ell(p, 300, 300, 110, 36, "rubber"),
         ell(p, 300, 296, 56, 18, "metal")]
    for i in range(8):
        a = 2 * math.pi * i / 8
        o.append(circ(p, 300 + 158 * math.cos(a), 306 + 52 * math.sin(a), 6, "metal"))
    return "".join(o)


def d_divider(p, r):
    o = [path(p, "M110,330 L150,210 L480,210 L450,330 Z", "metal"),
         path(p, "M110,330 L450,330 L450,356 L110,356 Z", "dark")]
    for i in range(7):
        x = 190 + i * 38
        o.append(rr(p, x, 238, 18, 70, 8, "dark"))
    return "".join(o)


def d_coupling(p, r):
    o = [rr(p, 110, 236, 130, 110, 14, "metal"), rr(p, 360, 236, 130, 110, 14, "metal"),
         rr(p, 230, 252, 140, 78, 10, "dark"), rr(p, 262, 262, 76, 58, 8, "accent"),
         ell(p, 110, 291, 14, 55, "dark"), ell(p, 490, 291, 14, 55, "dark"),
         circ(p, 175, 236, 12, "chrome"), circ(p, 425, 236, 12, "chrome")]
    return "".join(o)


def d_hook(p, r):
    o = [path(p, "M200,170 L270,170 L270,350 Q270,420 340,420 Q410,420 410,350 L410,300 L370,300 L370,350 Q370,380 340,380 Q310,380 310,350 L310,130 L200,130 Z", "metal"),
         circ(p, 235, 150, 14, "dark")]
    return "".join(o)


def d_screw(p, r):
    o = [path(p, "M180,206 L420,206 L440,246 L420,286 L180,286 L160,246 Z", "metal"),
         circ(p, 300, 246, 22, "dark"),
         rr(p, 276, 286, 48, 150, 4, "metal")]
    for y in range(296, 434, 14):
        o.append(f'<line x1="276" y1="{y}" x2="324" y2="{y + 8}" {p.line(opacity=0.6)}/>')
    return "".join(o)


def d_pin(p, r):
    o = [path(p, "M150,270 L450,250 L450,330 L150,310 Z", "metal"),
         rr(p, 110, 262, 50, 56, 6, "chrome"),
         ell(p, 450, 290, 10, 40, "dark"),
         rr(p, 250, 250, 12, 60, 0, "accent")]
    return "".join(o)


def d_spindle(p, r):
    o = [rr(p, 110, 270, 380, 40, 8, "chrome"),
         rr(p, 150, 238, 90, 104, 12, "metal"),
         rr(p, 460, 252, 50, 76, 10, "dark"),
         rr(p, 90, 256, 30, 68, 8, "accent")]
    for x in range(260, 456, 12):
        o.append(f'<line x1="{x}" y1="270" x2="{x + 6}" y2="310" {p.line(opacity=0.6)}/>')
    return "".join(o)


def d_tube(p, r):
    o = [f'<path d="M130,360 C130,190 470,190 470,360" fill="none" stroke="{"#7dd3fc" if p.bp else "#3a3d44"}" stroke-width="{4 if p.bp else 46}" stroke-linecap="round"/>']
    if not p.bp:
        o.append('<path d="M130,360 C130,190 470,190 470,360" fill="none" stroke="#6b7078" stroke-width="10" stroke-linecap="round" opacity=".6" transform="translate(0,-10)"/>')
    o += [rr(p, 104, 346, 52, 56, 6, "metal"), rr(p, 444, 346, 52, 56, 6, "metal")]
    return "".join(o)


def d_sponge(p, r):
    rng = random.Random(7)
    o = [path(p, "M150,240 L400,226 Q450,224 452,270 L450,340 Q448,382 400,384 L190,392 Q140,394 140,344 Z", "sponge")]
    if not p.bp:
        for _ in range(60):
            o.append(f'<ellipse cx="{rng.randint(170, 430)}" cy="{rng.randint(250, 372)}" rx="{rng.randint(4, 10)}" ry="{rng.randint(3, 8)}" fill="#a9801b" opacity=".45"/>')
    return "".join(o)


def d_technotrans(p, r):
    o = [rr(p, 150, 190, 300, 210, 20, "metal"),
         rr(p, 178, 218, 160, 90, 10, "dark"),
         rr(p, 190, 232, 136, 22, 4, "accent"),
         circ(p, 396, 262, 34, "chrome"), circ(p, 396, 262, 14, "dark")]
    for i in range(5):
        o.append(rr(p, 180 + i * 34, 340, 22, 36, 4, "dark"))
    return "".join(o)


def d_motor(p, r):
    o = [rr(p, 170, 230, 230, 130, 18, "metal"), rr(p, 130, 262, 44, 66, 6, "dark"),
         rr(p, 396, 282, 120, 26, 6, "chrome"), rr(p, 214, 196, 80, 40, 8, "dark"), rr(p, 190, 296, 190, 14, 0, "accent")]
    for x in (214, 250, 286, 322, 358):
        o.append(f'<line x1="{x}" y1="238" x2="{x}" y2="352" {p.line(opacity=0.35)}/>')
    return "".join(o)


def d_sensor(p, r):
    o = [rr(p, 190, 220, 200, 120, 16, "dark"), rr(p, 214, 244, 150, 72, 10, "metal"), circ(p, 289, 280, 24, "accent"),
         rr(p, 390, 262, 90, 36, 10, "metal"), f'<path d="M480,280 C540,280 520,380 450,400" {p.line(color="#14151a", sw=8)}/>']
    return "".join(o)


def d_switch(p, r):
    o = [rr(p, 190, 250, 210, 120, 14, "metal"), rr(p, 224, 286, 140, 56, 8, "dark"),
         f'<path d="M290,250 L330,170 L372,186" {p.line(color="#14151a", sw=10, extra="stroke-linecap=\"round\"")}/>',
         circ(p, 376, 188, 22, "chrome")]
    return "".join(o)


def d_button(p, r):
    o = [ell(p, 300, 380, 150, 36, "dark"), rr(p, 168, 300, 264, 80, 10, "metal"), ell(p, 300, 300, 132, 36, "dark"),
         rr(p, 190, 232, 220, 76, 38, "accent"), ell(p, 300, 232, 110, 30, "accent")]
    return "".join(o)


def d_bulb(p, r):
    o = [path(p, "M300,150 C220,150 190,230 224,288 C246,326 250,336 250,356 L350,356 C350,336 354,326 376,288 C410,230 380,150 300,150 Z", "metal"),
         rr(p, 250, 356, 100, 64, 8, "chrome"), rr(p, 258, 372, 84, 8, 2, "dark"), rr(p, 258, 392, 84, 8, 2, "dark"),
         f'<path d="M270,300 L284,230 L300,290 L316,230 L330,300" {p.line(color="#d97706", sw=4)}/>']
    return "".join(o)


def d_blade(p, r):
    cx, cy, n = 300, 290, 24
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        step = 2 * math.pi / n
        for frac, rad in ((0.0, 118), (0.5, 148), (0.55, 118)):
            ang = a + frac * step
            pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts) + " Z"
    return path(p, d, "metal") + circ(p, cx, cy, 36, "dark") + circ(p, cx, cy, 14, "chrome")


def d_nozzle(p, r):
    o = [rr(p, 140, 262, 170, 56, 10, "metal"), path(p, "M310,262 L420,296 L420,284 L310,318 Z", "chrome"),
         rr(p, 418, 270, 70, 40, 6, "dark"), rr(p, 170, 238, 40, 28, 4, "accent")]
    for i in range(3):
        o.append(f'<path d="M500,{280 + i * 14} q26,4 40,{-6 + i * 10}" {p.line(opacity=0.5)}/>')
    return "".join(o)


def d_spanner(p, r):
    o = [path(p, "M140,360 L330,170 C318,120 372,96 410,120 L378,152 L396,184 L430,186 L460,154 C484,194 450,248 400,252 L210,430 Z", "metal"),
         circ(p, 170, 392, 14, "dark")]
    return "".join(o)


def d_bar(p, r):
    o = [rr(p, 100, 270, 400, 46, 6, "metal"), rr(p, 100, 270, 400, 12, 4, "accent"), rr(p, 100, 270, 22, 46, 4, "dark"), rr(p, 478, 270, 22, 46, 4, "dark")]
    for x in range(150, 470, 40):
        o.append(f'<line x1="{x}" y1="316" x2="{x}" y2="298" {p.line(opacity=0.5)}/>')
    return "".join(o)


def d_wedge(p, r):
    return path(p, "M150,360 L450,360 L450,300 L150,250 Z", "metal") + path(p, "M150,250 L450,300 L450,284 L170,232 Z", "accent")


def d_shaft(p, r):
    o = [rr(p, 120, 262, 360, 84, 10, "metal"), rr(p, 70, 290, 60, 28, 4, "chrome"), rr(p, 470, 290, 60, 28, 4, "chrome"),
         rr(p, 120, 262, 360, 14, 4, "accent")]
    for x in (170, 230, 290, 350, 410):
        o.append(f'<line x1="{x}" y1="276" x2="{x}" y2="346" {p.line(opacity=0.3)}/>')
    return "".join(o)


def d_belt(p, r):
    return ("".join([rr(p, 140, 200, 320, 190, 90, "rubber"), rr(p, 176, 236, 248, 118, 56, "dark")]) +
            "".join(rr(p, 150 + i * 26, 198, 12, 12, 2, "metal") for i in range(12)))


def d_ring(p, r):
    return circ(p, 300, 290, 140, "metal") + circ(p, 300, 290, 66, "dark") + circ(p, 300, 290, 120, "chrome") + circ(p, 300, 290, 72, "dark")


def d_latch(p, r):
    o = [rr(p, 190, 230, 220, 150, 16, "metal"), rr(p, 220, 262, 100, 84, 8, "dark"), circ(p, 360, 304, 22, "chrome"),
         path(p, "M410,300 L490,260 L500,290 L420,330 Z", "accent")]
    return "".join(o)


def d_clamp(p, r):
    o = [rr(p, 150, 300, 300, 70, 8, "metal"), path(p, "M170,300 L170,230 Q170,196 210,196 L400,196 L400,250 L240,250 L240,300 Z", "chrome"),
         circ(p, 420, 330, 18, "dark"), rr(p, 250, 306, 160, 16, 4, "accent")]
    return "".join(o)


def d_brush(p, r):
    o = [rr(p, 150, 190, 300, 70, 14, "dark")]
    for i in range(20):
        x = 160 + i * 14
        o.append(f'<line x1="{x}" y1="260" x2="{x + (i % 3) - 1}" y2="360" {p.line(color="#8b6f47", sw=7)}/>')
    return "".join(o)


def d_box(p, r):
    o = [rr(p, 160, 240, 280, 130, 12, "metal"), rr(p, 190, 200, 220, 48, 8, "dark")]
    for i, x in enumerate(range(204, 400, 38)):
        o.append(rr(p, x, 212, 26, 28, 4, "accent"))
    return "".join(o)


def d_roll(p, r):
    o = [ell(p, 300, 380, 150, 30, "dark"), rr(p, 150, 230, 300, 150, 10, "accent"), ell(p, 300, 230, 150, 34, "accent"),
         ell(p, 300, 230, 56, 14, "dark")]
    return "".join(o)


def d_sheet(p, r):
    o = []
    for i in range(5):
        y = 360 - i * 22
        o.append(path(p, f"M150,{y} L400,{y} L460,{y - 36} L210,{y - 36} Z", "rubber" if i % 2 == 0 else "dark"))
    o.append(path(p, "M150,250 L400,250 L460,214 L210,214 Z", "accent"))
    return "".join(o)


def d_filter(p, r):
    o = [rr(p, 160, 210, 280, 170, 8, "metal"), rr(p, 178, 228, 244, 134, 4, "sponge")]
    for x in range(196, 420, 22):
        o.append(f'<line x1="{x}" y1="230" x2="{x}" y2="360" {p.line(color="#b88512", opacity=0.6)}/>')
    return "".join(o)


def d_bag(p, r):
    o = [path(p, "M190,220 L410,220 L430,380 L170,380 Z", "metal"), path(p, "M190,220 Q300,250 410,220 L410,236 Q300,266 190,236 Z", "chrome"),
         rr(p, 230, 296, 140, 40, 6, "accent")]
    return "".join(o)



def d_generic(p, r):
    return d_screw(p, r)


DRAW = {
    "valve": d_valve, "cylinder": d_cylinder, "piston": d_piston, "sucker": d_sucker,
    "gripper": d_gripper, "gripper_drum": d_gripper_drum, "spring": d_spring, "bearing": d_bearing,
    "cam": d_cam, "gear": d_gear, "worm": d_worm, "wheel": d_wheel, "bellows": d_bellows,
    "diaphragm": d_diaphragm, "divider": d_divider, "coupling": d_coupling, "hook": d_hook,
    "screw": d_screw, "pin": d_pin, "spindle": d_spindle, "tube": d_tube, "sponge": d_sponge,
    "technotrans": d_technotrans, "generic": d_generic,
    "motor": d_motor, "sensor": d_sensor, "switch": d_switch, "button": d_button, "bulb": d_bulb, "blade": d_blade,
    "nozzle": d_nozzle, "spanner": d_spanner, "bar": d_bar, "wedge": d_wedge, "shaft": d_shaft, "belt": d_belt,
    "ring": d_ring, "latch": d_latch, "clamp": d_clamp, "brush": d_brush, "box": d_box, "tape": d_roll, "film": d_roll,
    "sheet": d_sheet, "filter": d_filter, "bag": d_bag,
}


# ── SVG shells ───────────────────────────────────────────────────────────────

def esc(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def defs(accent):
    return f"""<defs>
<radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e9ebef"/></radialGradient>
<linearGradient id="metal" x1="0" x2="1"><stop offset="0" stop-color="#7c828b"/><stop offset=".22" stop-color="#e9ecf0"/><stop offset=".5" stop-color="#b3b8bf"/><stop offset=".8" stop-color="#f4f5f7"/><stop offset="1" stop-color="#7c828b"/></linearGradient>
<linearGradient id="chrome" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#aeb4bc"/><stop offset=".55" stop-color="#6c727b"/><stop offset="1" stop-color="#d9dde2"/></linearGradient>
<linearGradient id="dark" x1="0" x2="1"><stop offset="0" stop-color="#14151a"/><stop offset=".35" stop-color="#454952"/><stop offset="1" stop-color="#14151a"/></linearGradient>
<linearGradient id="rubber" x1="0" x2="1"><stop offset="0" stop-color="#0f1013"/><stop offset=".4" stop-color="#3b3f47"/><stop offset="1" stop-color="#0f1013"/></linearGradient>
<linearGradient id="accent" x1="0" x2="1"><stop offset="0" stop-color="{accent}"/><stop offset=".4" stop-color="#ffffff" stop-opacity=".55"/><stop offset="1" stop-color="{accent}"/></linearGradient>
<linearGradient id="sponge" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#ffe27a"/><stop offset="1" stop-color="#e0aa24"/></linearGradient>
<radialGradient id="sh" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#000" stop-opacity=".28"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="sweep" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
</defs>"""


def plate(part_no, name, accent, dark=False, sku=""):
    fg = "#e2e8f0" if dark else "#14151a"
    bg = "rgba(255,255,255,0.08)" if dark else "rgba(255,255,255,0.92)"
    stroke = "#38bdf8" if dark else "#e3e5e9"
    label = esc(name)[:38]
    # Parts with no manufacturer number show their Printex SKU instead of a
    # "No part number" placeholder on the picture.
    num = esc(part_no) if part_no else esc(sku or "")
    heading = "PART NO." if part_no else "PRINTEX SKU"
    return (f'<g font-family="Inter,Segoe UI,Arial,sans-serif">'
            f'<rect x="40" y="478" width="520" height="84" rx="20" fill="{bg}" stroke="{stroke}"/>'
            f'<rect x="40" y="478" width="10" height="84" rx="5" fill="{accent}"/>'
            f'<text x="68" y="512" font-size="15" fill="{"#94a3b8" if dark else "#6b7078"}" letter-spacing="1.5">{heading}</text>'
            f'<text x="68" y="544" font-size="26" font-weight="700" fill="{fg}" font-family="Consolas,Menlo,monospace">{num}</text>'
            f'<text x="548" y="544" font-size="17" text-anchor="end" fill="{fg}">{label}</text></g>')


def render_svg(kind, name, part_no, accent, seed, sku=""):
    p = Pen("render")
    rng = random.Random(seed)
    tilt = rng.uniform(-4, 4)
    scale = rng.uniform(0.94, 1.04)
    body = DRAW[kind](p, rng)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" role="img" aria-label="{esc(name)} {esc(part_no)}">
{defs(accent)}
<rect width="600" height="600" rx="28" fill="url(#bg)"/>
<circle cx="500" cy="90" r="150" fill="{accent}" opacity=".08"/>
<circle cx="90" cy="520" r="120" fill="{accent}" opacity=".06"/>
<ellipse cx="300" cy="448" rx="190" ry="22" fill="url(#sh)"><animate attributeName="rx" values="190;170;190" dur="5s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;.6;1" dur="5s" repeatCount="indefinite"/></ellipse>
<g transform="translate(300 290) scale({scale:.3f}) rotate({tilt:.1f}) translate(-300 -290)">
<g><animateTransform attributeName="transform" type="translate" values="0 0;0 -9;0 0" dur="5s" repeatCount="indefinite"/>
{body}
</g></g>
<rect x="-200" y="0" width="120" height="600" fill="url(#sweep)" transform="skewX(-18)" opacity=".7"><animate attributeName="x" values="-260;720" dur="6s" repeatCount="indefinite"/></rect>
{plate(part_no, name, accent, sku=sku)}
</svg>"""


def blueprint_svg(kind, name, part_no, accent, seed, sku=""):
    p = Pen("blueprint")
    body = DRAW[kind](p, random.Random(seed))
    grid = "".join(f'<line x1="{x}" y1="0" x2="{x}" y2="600" stroke="#38bdf8" stroke-opacity=".10"/><line x1="0" y1="{x}" x2="600" y2="{x}" stroke="#38bdf8" stroke-opacity=".10"/>' for x in range(0, 601, 30))
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" role="img" aria-label="{esc(name)} blueprint">
<rect width="600" height="600" rx="28" fill="#0b1b34"/>
{grid}
<g transform="translate(0 -10)">{body}</g>
<g stroke="#fbbf24" stroke-width="1.5" fill="none"><line x1="100" y1="446" x2="500" y2="446"/><line x1="100" y1="438" x2="100" y2="454"/><line x1="500" y1="438" x2="500" y2="454"/></g>
<text x="300" y="440" text-anchor="middle" font-size="13" fill="#fbbf24" font-family="Consolas,monospace">REFER TO PART NO. FOR EXACT DIMENSIONS</text>
<text x="40" y="52" font-size="14" fill="#7dd3fc" font-family="Consolas,monospace" letter-spacing="2">TECHNICAL VIEW  /  SCALE N.T.S.</text>
{plate(part_no, name, "#38bdf8", dark=True, sku=sku)}
</svg>"""


def _spec_bits(name):
    """Facts that can be read straight off the register name, so each part's
    description says something specific to it (size, coils, colour, origin)."""
    out = []
    m = re.search(r"(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)(?:\s*[x×]\s*(\d+(?:\.\d+)?))?\s*mm", name, re.I)
    if m:
        dims = " × ".join(g for g in m.groups() if g)
        out.append(f"Size: {dims} mm.")
    m = re.search(r"(\d+)\s*coils?", name, re.I)
    if m:
        out.append(f"{m.group(1)} coils.")
    m = re.search(r"(black|white|yellow|red|blue|green|grey|gray)", name, re.I)
    if m:
        out.append(f"Colour: {m.group(1).lower()}.")
    if re.search(r"\(original\)", name, re.I):
        out.append("Original (OEM-grade) item.")
    return out


def build_description(name, part_no, kind, col, machines):
    title, why, tags = TYPE_COPY[kind]
    if title.lower() in name.lower():
        bits = [f"{name} for offset printing presses."]
    else:
        bits = [f"{name} — {title[0].lower() + title[1:]} for offset printing presses."]
    bits.extend(_spec_bits(name))
    if machines:
        bits.append("Used on / listed for: " + ", ".join(machines) + ".")
    bits.append(why)
    if part_no:
        bits.append(f"Quote part number {part_no} when ordering or comparing with a supplier's catalogue.")
    else:
        bits.append("This register line has no manufacturer part number — match by size/description and photo before ordering.")
    short = f"{title}" + (f" · {part_no}" if part_no else "")
    return " ".join(bits), short, sorted(set(tags + [t.lower() for t in machines]))


# ── what each part DOES in the press ─────────────────────────────────────────
# (tagline shown on the card, longer "what it does" for the part drawer).
# Written for offset sheet-fed presses (Heidelberg SM/CD/XL/GTO/MO/PM, Muller
# Martini, MBO). Where a register name is ambiguous the wording stays general
# rather than guessing.
FUNCTION = {
    "sucker": (
        "Lifts the top sheet off the pile with vacuum and carries it to the feed table.",
        "Mounted on the feeder's suction head. Vacuum through the sucker lifts and separates the top sheet from the pile and "
        "hands it forward, one sheet at a time. Suckers are fitted in sets, so replace the whole set when the rubber hardens, "
        "cracks or loses its seal. Worn suckers show up as weak lift, double sheets, skewed or missed sheets.",
    ),
    "bellows": (
        "Pleated rubber sucker that stretches and collapses to pick up each sheet.",
        "A bellows (pleated) sucker on the feeder head: it expands to reach the pile and collapses as vacuum lifts the sheet, "
        "which separates the top sheet cleanly. Cracked folds or a stiff bellows cause air leaks, weak lift and double feeds. "
        "Replace in sets so every sucker lifts evenly.",
    ),
    "diaphragm": (
        "Flexible membrane that turns air pressure into movement in a pneumatic unit.",
        "A rubber membrane inside a pneumatic actuator (for example the Autoplate plate-clamping unit). Air pressure flexes it to "
        "open or close the mechanism; when it tears or hardens the unit leaks air, moves slowly or fails to clamp.",
    ),
    "valve": (
        "Switches compressed air or vacuum on and off to a press function.",
        "Part of the press's pneumatic control: it directs compressed air or vacuum to the feeder, sheet transfer or delivery "
        "function it serves. A failing valve shows as weak or lost suction, sluggish or stuck movement, or air hissing from the unit. "
        "Match the part number exactly — valves look alike but differ in ports and coil voltage.",
    ),
    "cylinder": (
        "Pneumatic cylinder: air pressure pushes a rod to move a press component.",
        "Converts compressed air into straight-line motion, for example to clamp, lift or position a press part. Check the rod for "
        "scoring and the seals for leaks when replacing; a worn cylinder moves slowly, jerkily or loses force.",
    ),
    "piston": (
        "Moving element inside a pneumatic cylinder that carries the air force to the rod.",
        "Slides inside the cylinder bore and transfers air pressure to the rod. Worn piston seals let air bypass, giving slow "
        "strokes, jerky motion or loss of holding force.",
    ),
    "tube": (
        "Inflatable airbag tube that clamps the printing plate when air is applied.",
        "Pneumatic bag in the plate-clamping system: air inflates it to hold the plate firmly in the clamp and releases when "
        "vented. A leaking tube means the plate will not clamp or slips during make-ready.",
    ),
    "gripper": (
        "Holds the sheet's edge and carries it through the press.",
        "Grippers clamp the leading edge of the sheet and carry it from the feed table through each printing unit to delivery. "
        "They must close with equal pressure along the cylinder: worn or uneven grippers cause register errors, slipping sheets, "
        "marking and misfeeds. Replace pads and tips in matched sets.",
    ),
    "gripper_drum": (
        "Gripper drum: the cylinder that carries the sheet's grippers.",
        "Carries the row of grippers that pass the sheet from one cylinder to the next at press speed. Wear or damage here "
        "causes sheet transfer faults and register problems, so it is normally replaced as a set with its grippers.",
    ),
    "spring": (
        "Spring that returns, tensions or loads a moving linkage in the press.",
        "Provides the return force or tension for a lever, gripper or feeder mechanism. Springs fatigue gradually — a weak spring "
        "gives sluggish or incomplete movement, so replace them in pairs or sets to keep tension even.",
    ),
    "cam": (
        "Cam follower: the roller that follows a cam track to time the press's movements.",
        "A bearing roller riding a cam track, turning the cam's rotation into precise lever motion for grippers, swing arms and "
        "feeder timing. A rough, noisy or flat-spotted follower must be replaced before it damages the cam track.",
    ),
    "bearing": (
        "Supports a rotating shaft or roller and lets it turn with little friction.",
        "Carries the load of a shaft or roller in the press drive and transfer system. Noise, heat or play are signs of wear; "
        "replace before it damages the shaft or housing. Always match the full bearing code.",
    ),
    "worm": (
        "Worm drive: transmits rotation through a right angle for adjustments and drives.",
        "A worm and worm wheel transmit rotation at 90° with high reduction, used in register and setting mechanisms. "
        "Wear shows as backlash or lost adjustment.",
    ),
    "gear": (
        "Gear that transmits drive between shafts at a fixed ratio.",
        "Part of the press drive train, keeping shafts turning in step. Worn or chipped teeth cause noise, vibration and register errors.",
    ),
    "wheel": (
        "Friction wheel: drives or guides material by gripping it.",
        "A rubber-faced wheel that moves or controls paper and parts by friction. Hardened or glazed rubber slips; replace "
        "when it no longer grips or has worn flat.",
    ),
    "divider": (
        "Ink divider: splits or narrows the ink fountain so ink stays where you need it.",
        "Placed in the ink duct to partition the ink fountain, so different inks can run side by side or the ink width matches the "
        "job. A worn or badly fitting divider lets ink leak across zones.",
    ),
    "coupling": (
        "Joins two shafts or lines so drive or air passes through.",
        "A connector that couples two shafts (drive) or two lines (air) together. Wear shows as slip, play or leaks.",
    ),
    "hook": (
        "Blanket hook: holds the rubber blanket's bar to the blanket cylinder.",
        "Hooks engage the blanket bar so the blanket can be tensioned flat on the cylinder. Bent or worn hooks let the blanket "
        "loosen or sit unevenly, causing print faults like slurring or ghosting.",
    ),
    "screw": (
        "Fastener that locks or holds a press component in position.",
        "Grub and locking screws secure collars, gears and fittings to shafts so settings stay put. Use the right size and "
        "tighten evenly; damaged heads or threads should be replaced.",
    ),
    "pin": (
        "Locating pin that guides or positions a press part.",
        "Holds components in an exact position (guides, rulers, linkages). A worn or bent pin allows play and misregister.",
    ),
    "spindle": (
        "Adjusting spindle / rod: a threaded shaft used to set a position by turning.",
        "Threaded spindle that moves a part in or out for setting-up and fine adjustment (for example feeder or delivery settings). "
        "Worn thread gives play and settings that will not hold.",
    ),
    "technotrans": (
        "Spare for the Technotrans dampening-solution / cooling unit.",
        "Technotrans units circulate and cool the dampening (fount) solution so temperature and flow stay stable during the run. "
        "Order against the Technotrans part number on the unit.",
    ),
    "sponge": (
        "Foam sponge used in the press for cleaning and absorbing.",
        "Soft sponge element used for wiping and absorbing liquid in press upkeep. Replace when it hardens, tears or stops "
        "absorbing.",
    ),
    "motor": ("Small electric motor that makes a press adjustment, such as an ink key.", "Drives the ink-zone (ink key) screws so the operator can raise or lower the ink flow in each zone from the console. A weak or dead motor leaves that zone stuck at its last setting."),
    "sensor": ("Detects sheets, positions or liquid level and tells the press control.", "Feeds a signal to the press control when a sheet arrives, a part reaches position or the dampening water level changes. If it is dirty or failing, expect false 'no sheet' stops or missed detections."),
    "switch": ("Limit switch: stops or changes a movement at the end of its travel.", "Mechanical switch pressed by a moving part at a set position, sending a signal to the press control. A worn switch stops the press at the wrong moment or not at all."),
    "button": ("Operator button or control on the press console.", "Used by the operator to start, stop, jog or select functions, or (potentiometer) to dial in a setting. Replace when it sticks or makes poor contact."),
    "bulb": ("Indicator or inspection lamp.", "Lights the console or sheet inspection area, or signals a function. Fit the same voltage and base type."),
    "blade": ("Blade for cutting, scraping or doctoring.", "Used where a clean edge is needed, such as doctor blades on a coating unit or toothed blades in accessories. Count the teeth and check the width — they are not interchangeable."),
    "nozzle": ("Directs air or vacuum at the right spot on the feeder or delivery.", "Blows or draws air where the press needs it, for example the suction at the pile or the blast that frees the sheet. A blocked or cracked nozzle gives uneven air and weak lift."),
    "spanner": ("Special spanner for press settings.", "A shaped wrench used for plate mounting and clamp adjustments so they can be tightened evenly."),
    "bar": ("Bar-type part: cutting stick, ruler or gauge.", "Cutting sticks are the soft strips a cutting knife works against; replace when they are grooved. Rulers and gauges set or check positions."),
    "wedge": ("Small wedge that sets or supports the paper pile edge.", "Keeps the sheet pile or edge at the right angle. Replace when chipped."),
    "shaft": ("Roller, shaft or journal in the dampening, inking or drive system.", "Carries or turns a roller in the unit. Look for grooves, flats and bearing play."),
    "belt": ("Endless or timing belt that carries sheets or drive.", "Replace on cracks, stretch or glazing; a slipping belt gives timing or sheet-transport faults."),
    "ring": ("Washer, bushing, ring or seal.", "Spaces, locks or seals an assembly. Fit a new one each time the assembly is opened."),
    "latch": ("Latch or lock that holds a guard or lever in place.", "Keeps a guard or lever closed. Replace when it no longer catches."),
    "clamp": ("Plate clamp: holds the printing plate on the plate cylinder.", "Clamps the plate edge so it stays in register. A worn clamp lets the plate slip."),
    "brush": ("Cleaning or feeding brush.", "Brushes sheets or surfaces clean as they pass; replace when worn short."),
    "box": ("Numbering box that prints consecutive numbers.", "Fitted on a GTO to number sheets. Straight and convex boxes are different shapes."),
    "tape": ("Adhesive or insulating tape for upkeep and make-ready.", "Used for packing, holding and insulating during press upkeep."),
    "film": ("Protective film or ink-duct foil.", "Lines the ink duct so colour changes and cleaning are quicker, and protects rollers from ink build-up. Ordered by the box."),
    "sheet": ("Blanket, jacket, underlay or packing sheet.", "Covers or packs a cylinder: blankets carry the ink image to the paper, impression and transfer jackets cover the sheet-carrying cylinders, underlay adjusts packing height. Thickness and size must match the press."),
    "filter": ("Filter pad or element for air, compressor or fumes.", "Cleans the air or fume stream. Replace on schedule — a clogged filter cuts suction and air performance."),
    "bag": ("Bag or sack used with the dampening and filter units.", "Holds or filters material in the unit; check the size before ordering."),
    "generic": (
        "Press spare part.",
        "Spare part for an offset printing press. Confirm fit using the part number or the press model before ordering.",
    ),
}


def build_functionality(name, kind, machines):
    """(tagline, long) for one part — the type's explanation, refined by what the name says."""
    n = name.lower()
    tag, long_ = FUNCTION.get(kind, FUNCTION["generic"])
    if kind == "gripper":
        if "delivery" in n:
            tag = "Delivery gripper: takes the printed sheet and releases it onto the delivery pile."
        elif "feed" in n:
            tag = "Feed gripper: takes the sheet from the feed table and starts it through the press."
        elif "impression" in n:
            tag = "Impression-cylinder gripper: holds the sheet's edge while it is printed."
        elif "swing" in n:
            tag = "Swing-arm gripper: swings the sheet from the feed table into the first printing unit."
        elif "transfer" in n:
            tag = "Transfer gripper: hands the sheet from one cylinder to the next."
        elif "tip" in n:
            tag = "Gripper tips: the wearing contact surface that clamps the sheet edge."
        elif "pad" in n:
            tag = "Gripper with rubber pad: clamps the sheet edge firmly without marking it."
        elif "die cutter" in n:
            tag = "Delivery gripper for die-cutter work: carries stiff, cut sheets to the delivery."
    elif kind == "valve":
        if "solenoid" in n:
            tag = "Solenoid valve: electrically switches air or vacuum to a press function."
        elif "vibrator" in n:
            tag = "Vibrator valve: air valve in the pneumatic circuit of the press."
        elif "control" in n:
            tag = "Control valve: regulates the air flow to a press function."
        elif "pneumatic" in n:
            tag = "Pneumatic valve: directs compressed air to a press function."
        elif "cylinder" in n:
            tag = "Cylinder valve: controls the air feeding a pneumatic cylinder."
    elif kind == "spring":
        if "sucker" in n:
            tag = "Spring in the feeder sucker assembly: supplies the return / tension force."
        elif "torsion" in n:
            tag = "Torsion spring: twists to return or load a lever or gripper."
        elif "compression" in n:
            tag = "Compression spring: pushes a part back out after it is pressed in."
        elif "tension" in n:
            tag = "Tension spring: pulls a part back to its rest position."
        elif "rod" in n:
            tag = "Spring rod: spring-loaded rod that keeps a linkage under tension."
    elif kind == "bearing" and "one way" in n:
        tag = "One-way bearing: lets a shaft turn freely in one direction only."
    elif kind == "diaphragm" and "clip" in n:
        tag = "Clip that holds the diaphragm in place in its housing."
        long_ = "Retains the Autoplate diaphragm in its housing so it keeps sealing under air pressure. Replace if bent or loose."
    elif kind == "sucker" and "rod" in n:
        tag = "Rod that carries the feeder sucker."
    elif kind == "sucker" and "block cup" in n:
        tag = "Block cup: small suction cup that holds or lifts a sheet or block."
    elif kind == "sucker" and "cap" in n:
        tag = "Cap sucker: suction cap that lifts sheets at the feeder (Muller Martini)."
    elif kind == "wheel":
        tag = "Friction wheel: drives or guides material by gripping it."
    if machines:
        long_ += " Fits / listed for: " + ", ".join(machines) + "."
    return tag, long_


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "backend" / "app" / "scripts" / "printex_parts.json"
    raw = json.loads(src.read_text(encoding="utf-8"))
    parts = raw["parts"] if isinstance(raw, dict) and "parts" in raw else raw
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    media = {}
    for part in parts:
        name = part.get("name") or ""
        part_no = part.get("part_number") or ""
        slug = (part.get("sku") or "").lower()   # files + JSON are keyed by SKU
        if not slug:
            continue
        col = part.get("register_column") or ""
        kind = detect(name)
        accent = CATEGORY_ACCENT.get(col, DEFAULT_ACCENT)
        seed = sum(ord(ch) * (i + 1) for i, ch in enumerate(slug)) % 10_000
        (OUT_DIR / f"{slug}-render.svg").write_text(render_svg(kind, name, part_no, accent, seed, part.get("sku") or ""), encoding="utf-8")
        (OUT_DIR / f"{slug}-blueprint.svg").write_text(blueprint_svg(kind, name, part_no, accent, seed, part.get("sku") or ""), encoding="utf-8")
        desc, short, tags = build_description(name, part_no, kind, col, machine_tags(name))
        tagline, functionality = build_functionality(name, kind, machine_tags(name))
        short = tagline
        images = [
            {"url": f"/parts/{slug}-render.svg", "alt": f"{name} — studio render"},
            {"url": f"/parts/{slug}-blueprint.svg", "alt": f"{name} — technical view"},
        ]
        thumb = f"/parts/{slug}-render.svg"
        # A real, openly licensed photo of this TYPE of part (see parts/photos/credits.json)
        # leads the gallery. It is representative, not the exact item — the alt text says so.
        pk = PHOTO_FALLBACK.get(kind, kind)
        if pk in PHOTO_CREDITS:
            c = PHOTO_CREDITS[pk]
            images.insert(0, {
                "url": f"/parts/photos/{pk}.jpg",
                "alt": f"{name} — representative photo ({c['license']}, {c['artist'] or 'Wikimedia Commons'})",
                "credit_url": c.get("page"),
            })
            thumb = f"/parts/photos/{pk}.jpg"
        media[part["sku"]] = {
            "thumbnail_url": thumb,
            "images": images,
            "description": desc,
            "short_description": short,
            "functionality": functionality,
            "tags": tags,
        }
    # Exact supplier photos found by part number (real_photos.json) outrank the representative ones.
    real_file = MEDIA_JSON.with_name("real_photos.json")
    if real_file.exists():
        for sku, r in json.loads(real_file.read_text(encoding="utf-8")).items():
            if sku in media:
                shot = {"url": r["url"], "alt": f"Photo from {r['shop']} (supplier listing for this exact part number)", "credit_url": r["page"]}
                media[sku]["images"] = [shot] + [i for i in media[sku]["images"] if i["url"] != r["url"]]
                media[sku]["thumbnail_url"] = r["url"]
    MEDIA_JSON.write_text(json.dumps(media, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(media)} parts -> {OUT_DIR} and {MEDIA_JSON}")


if __name__ == "__main__":
    main()
