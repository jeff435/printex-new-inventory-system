"""
One-time import of the earlier proforma invoices (13 Mar, then 13 Jul - 30 Nov
2026) that were not in the first proforma import, transcribed from the
company's own Excel files ("Printex_Proforma_Invoices" folder).

The folder holds ~127 spreadsheets but many are drafts/duplicates of the same
quote.  Only the FINAL version of each quote is imported; the superseded copies
are mentioned in the notes.  Not imported (nothing reliable to record):
  * the Smart Printers spare-parts lists of 9/10 Aug 2026 (no quantities,
    most prices blank, no totals) and the Modernlitho CD74 spare-parts lists
    that have no prices;
  * the Identity Promotions (Dar es Salaam) quote in US dollars, no totals.

Source quirks handled here:
  * invoice numbers are NOT unique in the source (870, 878, 883 ... recur for
    different customers/dates), so a repeat gets a -B / -C suffix, the same
    way PI-000951-B was done in the first import;
  * many sheets store the date with day and month swapped; the date used here
    is the one in the file name / the sheet read as day-month;
  * every total is recomputed with the app's own VAT/discount code and must
    equal the figure printed on the document, otherwise nothing is imported.

Like the other imports it runs once per database (data_imports marker), never
touches stock (free-text lines, no product link) and never overwrites an
existing invoice.  Also runnable:  python -m app.scripts.import_proformas_2026_full
"""
import asyncio
import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import select, text

from app.database import AsyncSessionLocal
from app.auth.models import User, UserRole, Branch
from app.proforma.models import ProformaInvoice, ProformaInvoiceItem, ProformaStatus
from app.proforma.kinds import infer_line_kind
from app.proforma.router import _compute_totals, _money
from app.scripts.import_proformas_2026 import _at, REVIEW

IMPORT_NAME = "proformas_mar_dec_2026_full"

D = date
CE, ML, IP, RP, SP = ("CARTON EXPERTS LIMITED", "MODERNLITHO LIMITED", "IPRESS LIMITED",
                      "THE REGAL PRESS LIMITED", "SMART PRINTERS LIMITED")
DOT, RAMCO, ELITE = "DOT PRINTERS LIMITED", "RAMCO PRINTING WORKS", "ELITE OFFSET LIMITED"
SR = "Repairs done on your {m} printing machine as per attached service reports."
CODE_NOTE = "Same content as PI-000723 of 13/03/2026."

# (description, part_number, quantity, unit price in KES — int or "123.45")
# Fields: no, customer, date, printed (total incl. VAT as printed), items,
# optional discount (%), discount_kes (+discount_pct) for an exact amount,
# vat=False when the document shows no VAT, notes.
INVOICES = [
    # ---- March 2026 -------------------------------------------------------
    dict(no=723, customer=ML, date=D(2026, 3, 13), printed="231710",
         items=[("CD74 delivery fans", "L4.115.2511", 10, 8350),
                ("CD74 lifting sucker springs", "66.028.010", 10, 1570),
                ("CD74 delivery stop", "L4.015.402F", 1, 23400),
                ("CD74 delivery stop", "L4.015.404F", 1, 23400),
                ("CD74 sidelay sensor D.S", "00.783.0388", 1, 53750)]),
    dict(no=734, customer=ML, date=D(2026, 3, 13), printed="512279.2",
         items=[("XL105 bushing", "00.580.1213", 5, 2250),
                ("XL105 complete assembly delivery suction slow down cpl", "F4.514.5415/03", 5, 73420),
                ("XL105 gear and drive", "F4.514.526, F4.541.508", 3, 19890),
                ("Special screws", "00.540.1536", 10, 360)]),
    # ---- July 2026 --------------------------------------------------------
    dict(no=878, customer="CREATIVE DESIGNS LIMITED", date=D(2026, 7, 13), printed="73660",
         items=[("Frontlay sensor", "G2.110.1461", 1, 63500)],
         notes=REVIEW + "the sheet is dated 13/06/2026 but the file name says 13th July 2026; July used."),
    dict(no=949, customer="CHROME PARTNERS LIMITED", date=D(2026, 7, 14), printed="290000",
         items=[("Pump assemblies, reference only C80-795", None, 1, "294117.65")],
         discount_pct=15, discount_kes="44117.65"),
    dict(no=868, customer="DALTON ENTERPRISES", date=D(2026, 7, 16), printed="101500",
         items=[("SM74 gripper tips", None, 50, 1750)],
         notes=REVIEW + "totals were blank on the sheet (computed: 87,500 + 16% VAT). The file name says "
                        "Carton Experts but the client on the sheet is Dalton Enterprise."),
    # ---- September 2026 ---------------------------------------------------
    dict(no=869, customer=ML, date=D(2026, 9, 15), printed="231710",
         items=[("CD74 delivery fans", "L4.115.2511", 10, 8350),
                ("CD74 lifting sucker springs", "66.028.010", 10, 1570),
                ("CD74 delivery stop", "L4.015.402F", 1, 23400),
                ("CD74 delivery stop", "L4.015.404F", 1, 23400),
                ("CD74 sidelay sensor D.S", "00.783.0388", 1, 53750)],
         notes=REVIEW + CODE_NOTE + " Possibly a re-issue of that quote."),
    dict(no=871, customer=RP, date=D(2026, 9, 15), printed="10092",
         items=[("GTO52 rubber wash-up blades", "69.010.180F", 2, 4350)]),
    dict(no=870, customer=ML, date=D(2026, 9, 16), printed="512279.2",
         items=[("XL105 bushing", "00.580.1213", 5, 2250),
                ("XL105 complete assembly delivery suction slow down cpl", "F4.514.5415/03", 5, 73420),
                ("XL105 gear and drive", "F4.514.526, F4.541.508", 3, 19890),
                ("Special screws", "00.540.1536", 10, 360)],
         notes="Final version. Earlier drafts of 15/09 (two lines, 438,886.00; and 4 assemblies, 353,718.80) "
               "were replaced by this one."),
    dict(no=870, customer=CE, date=D(2026, 9, 17), printed="53035.2",
         items=[("Pan roller gear shaft CD/SM102, 44 teeth", "71.030.210F", 2, 25400)], discount=10,
         notes="Final version with 10% discount (an earlier copy without discount was 58,928.00)."),
    dict(no=871, customer=CE, date=D(2026, 9, 18), printed="29580",
         items=[("Pan roller journal", "71.030.205", 2, 7250),
                ("Single paper separators", None, 4, 2750)]),
    dict(no=878, customer=CE, date=D(2026, 9, 21), printed="47159.8",
         items=[("Rubber suckers 32x13x0.8mm", None, 100, 80),
                ("SM102 barred blankets 1052x840x1.95mm", None, 3, 10885)]),
    dict(no=876, customer=RAMCO, date=D(2026, 9, 21), printed="20010",
         items=[("Grub screws", "L2.030.421", 2, 2350),
                ("Pulley", "F2.016.157", 1, 12550)],
         notes="Final version (an earlier copy had only the grub screws, 5,452.00)."),
    dict(no=878, customer=CE, date=D(2026, 9, 23), printed="49636.4",
         items=[("Intermediate gear 71.030.234 and pin 71.030.235 (sets)", None, 2, 15020),
                ("Pin (set)", "71.030.236", 1, 12750)]),
    dict(no=878, customer="EXCEL PACKAGING LIMITED", date=D(2026, 9, 23), printed="198360",
         items=[("SM102 repairs, S/R number 0951 (hrs)", None, "25.5", 3000),
                ("SM102 repairs, S/R number 0952 (hrs)", None, "31.5", 3000)],
         notes=SR.format(m="SM102")),
    dict(no=877, customer=RP, date=D(2026, 9, 22), printed="8700",
         items=[("Oil filter", "00.581.0246", 1, 7500)],
         notes="Revised quote (the first copy, no. 875 of 21/09, was 8,750.00 + VAT = 10,150.00)."),
    dict(no=870, customer=ML, date=D(2026, 9, 24), printed="313200",
         items=[("Torsional bar", "MV.038.322", 4, 45000),
                ("PM74 feeder suction belt", None, 3, 30000)],
         notes="Monthly invoice. The source sheet has typing slips (180.000.00 / 270.000.00); "
               "4 x 45,000 and 3 x 30,000 give 180,000 and 90,000 = 270,000, which matches the VAT printed."),
    dict(no=875, customer=SP, date=D(2026, 9, 24), printed="249400",
         items=[("Limit switches EN 60947", None, 2, 32500),
                ("Grease pressure control valve", "L4.002.015", 2, 75000)],
         notes="Monthly invoice, September 2026."),
    dict(no=956, customer=DOT, date=D(2026, 9, 25), printed="44080",
         items=[("SM74 repairs 13/08/2026, S/R number 0784 (hrs)", None, 8, 2000),
                ("SM74 repairs 15/08/2026, S/R number 0783 (hrs)", None, 8, 2000),
                ("SM74 repairs 11/09/2026, S/R number 0785 (hrs)", None, 3, 2000)],
         notes="Repairs on your SM74 printing machine as per attached service reports."),
    dict(no=990, customer=ML, date=D(2026, 9, 28), printed="31320",
         items=[("Overtime hours as per attached service report 0856 (hrs)", None, 9, 3000)],
         notes=REVIEW + "a second copy of this quote shows 10 hrs = 34,800.00 incl. VAT without the report "
                        "number; confirm which hours were billed."),
    dict(no=17, customer="(CLIENT NOT STATED)", date=D(2026, 9, 28), printed="356004",
         items=[("Restore operations of the automatic plate processor: solid state module (SSD), temperature "
                 "sensor, heater element; recalibration of the replenisher pumps after servicing", None, 1, 306900)],
         notes=REVIEW + "the source sheet has no client name; fill in the customer."),
    dict(no=899, customer=IP, date=D(2026, 9, 30), printed="60900",
         items=[("SM74 repairs, S/R number 0782 (hrs)", None, 8, 1750),
                ("SM74 repairs, S/R number 0786 (hrs)", None, 8, 1750),
                ("SM74 repairs, S/R number 0787 (hrs)", None, 8, 1750),
                ("SM74 repairs, S/R number 0788 (hrs)", None, 6, 1750)],
         notes=SR.format(m="SM74")),
    dict(no=993, customer=ML, date=D(2026, 9, 30), printed="14500",
         items=[("UV machine FC 80: refilling the impression/blanket cylinder dent with metal compound", None, 1, 12500)]),
    dict(no=954, customer=IP, date=D(2026, 9, 9), printed="98455",
         items=[("SM74 repairs, S/R number 0773 (hrs)", None, "2.5", 1750),
                ("SM74 repairs, S/R number 0777 (hrs)", None, 8, 1750),
                ("SM74 repairs, S/R number 0778 (hrs)", None, 5, 1750),
                ("SM74 repairs, S/R number 0779 (hrs)", None, 9, 1750),
                ("SM74 repairs, S/R number 0780 (hrs)", None, 9, 1750),
                ("SM74 repairs, S/R number 0781 (hrs)", None, 15, 1750)],
         notes=SR.format(m="SM74")),
    dict(no=968, customer=SP, date=D(2026, 9, 9), printed="34800",
         items=[("Disc for Polar knife change 274583", None, 1, 30000)]),
    dict(no=968, customer=RP, date=D(2026, 9, 9), printed="116000",
         items=[("Mechanical works, XL105: 2/09/2026 13:30-17:30 (hrs)", None, 4, 2000),
                ("Mechanical works, XL105: 3/09/2026 9:30-17:00 (hrs)", None, "7.5", 2000),
                ("Mechanical works, XL105: 4/09/2026 9:36-16:40 (hrs)", None, 7, 2000),
                ("Electrical works, XL105: 27/08/2026 9:00-11:00 (hrs)", None, 2, 2000),
                ("Electrical works, XL105: 31/08/2026 10:00-14:00 (hrs)", None, 4, 2000),
                ("Electrical works, XL105: 2/09/2026 9:00-10:30 (hrs)", None, "1.5", 2000),
                ("Electrical works, XL105: 2/09/2026 13:30-17:30 (hrs)", None, 4, 2000),
                ("Electrical works, XL105: 4/09/2026 9:30-16:40 (hrs)", None, 7, 2000),
                ("Electrical works, XL105: 5/09/2026 9:00-11:00 (hrs)", None, 2, 2000),
                ("XL105 soft start module repairs", None, 1, 22000)],
         notes="Final version of the 9 Sept hours invoice (earlier copies, no. 967, billed 43,000 and 59,000 "
               "before VAT)."),
    dict(no=969, customer=RP, date=D(2026, 9, 9), printed="283480.8",
         items=[("Matt air star filter", "F5.102.3801", 2, 12540),
                ("Compressor oil, original, CPL 150 (1 litre)", None, 4, 36550),
                ("Feeder grease cartridge GY193 400gm", "00.580.7972", 2, 23450),
                ("Feeder compressor vacuum filter", "F5.102.3502", 4, 6550)]),
    dict(no=970, customer="RAMCO PRINTING WORKS", date=D(2026, 9, 11), printed="22620",
         items=[("SM52 feeder suction belt", None, 1, 19500)]),
    dict(no=969, customer="RAMCO PRINTING WORKS", date=D(2026, 9, 11), printed="58150.8",
         items=[("SM52 impression jacket", "G1.011.273S", 2, 27850)], discount=10),
    # ---- October 2026 -----------------------------------------------------
    dict(no=983, customer="THE REGAL PRESS LIMITED", date=D(2026, 10, 2), printed="173466.4",
         items=[("Matt air star filter", "F5.102.3801", 2, 12540),
                ("Compressor oil, made in China, CPL 150 (1 litre)", None, 2, 26000),
                ("Feeder grease cartridge GY193 400gm", "00.580.7972", 2, 29680),
                ("Feeder compressor vacuum filter", "F5.102.3502", 2, 6550)],
         notes="Cheaper alternative to the 9 Sept parts quote (Chinese oil instead of original)."),
    dict(no=994, customer=IP, date=D(2026, 10, 2), printed="30015",
         items=[("Carbon vanes 130x45x5mm (1 set = 6 pcs)", None, 1, 28750)], discount=10),
    dict(no=985, customer="GUACCA STATIONERS LIMITED", date=D(2026, 10, 2), printed="208800",
         items=[("Full service of feeder compressor, electrical and mechanical works", None, 1, 180000)],
         notes="Terms of payment: 75% upon testing and commissioning, balance after completion."),
    dict(no=900, customer="DALTON ENTERPRISES", date=D(2026, 10, 5), printed="98600",
         items=[("SM74-5 printing unit 5 repairs (3 days labour): day 1 dismantle worn-out journals and take for "
                 "refilling at a workshop, open the duct motor and advise if repairable; days 2-3 clean the "
                 "journals, fit the rollers and do the setting", None, 1, 85000)],
         notes="Any spare part required will be charged separately. "
               + REVIEW + "the client name is only in the file name, not on the sheet."),
    dict(no=983, customer="INTER-FAMILY DIARIES", date=D(2026, 10, 5), printed="39440",
         items=[("Impression grippers", "22.011.032", 8, 2450),
                ("Impression grippers stop", "22.014.002", 18, 800)]),
    dict(no=868, customer=ML, date=D(2026, 10, 5), printed="244377.2",
         items=[("CD74 consumables: wash-up blades", None, 10, 3750),
                ("Sheet separators", "L4.028.168S", 10, 2150),
                ("Sheet separators", "L4.028.167S", 10, 2150),
                ("Suction tapes", "M2.015.870", 10, 3150),
                ("Suction tapes", "M2.015.871", 10, 3150),
                ("Filter mats 250x300 (bag)", None, 1, 2720),
                ("Filter mats 250x470 (bag)", None, 1, 2800),
                ("Protective films (box of 12 pcs)", None, 1, 6100),
                ("Lifting sucker nozzles", "66.028.809", 4, 1950),
                ("Rubber sucker 35x13x1.0mm", None, 100, 100),
                ("Rubber sucker 35x13x0.8mm", None, 100, 100),
                ("Bellows", None, 5, 4950),
                ("Lifting spring", None, 4, 750)]),
    dict(no=867, customer=ML, date=D(2026, 10, 9), printed="100340",
         items=[("XL105 consumables: lifting sucker nozzles", "F2.028.267S", 8, 3500),
                ("Bellows", None, 4, 6050),
                ("Protective foils (box of 12 pcs)", None, 2, 7400),
                ("Double layer single separators", None, 10, 1950)],
         notes="Final version of the XL105 consumables quote (earlier copies: 87,116.00 and 91,756.00 incl. VAT)."),
    dict(no=869, customer=ML, date=D(2026, 10, 9), printed="477340",
         items=[("XL105 spare parts: emergency buttons", None, 10, 6400),
                ("Carbon blades 95x45x4mm (1 set = 6 pcs)", None, 1, 18000),
                ("Control valves", "M2.184.1111", 10, 12400),
                ("Control valves", "M2.184.1131", 4, 36500),
                ("Coating unit toothed belts", "F3.040.352", 4, 7500),
                ("Coating blanket 1072x828x1.95", None, 2, 14750)]),
    dict(no=871, customer=ML, date=D(2026, 10, 9), printed="438584.4",
         items=[("CD74 carbon vanes 85x45x4mm", None, 7, 1570),
                ("CD74 carbon vanes 245x145x4mm", None, 7, 2850),
                ("CD74 ink duct motor", "L2.105.3051", 1, 347150)],
         notes=REVIEW + "on the source sheet the prices sit one row out of line with the item names; matched "
                        "by the unpriced draft of the same quote and the printed sub-total of 378,090.00."),
    dict(no=872, customer=ML, date=D(2026, 10, 9), printed="217616",
         items=[("Stahl folding machine solenoid valve", "GHNX4040.01.B210-06", 1, 36250),
                ("Stahl knife sensor", "244-307-02-00", 2, 43500),
                ("Stahl folding plastic forwarding wheels", "125-01-00", 10, 1670),
                ("Carbon vanes 160x37x4mm (1 set = 7 pcs)", None, 1, 30650),
                ("Stahl folding lifting sucker nozzle", None, 4, 1850),
                ("Lifting sucker spring", None, 8, 1200)]),
    dict(no=873, customer=ML, date=D(2026, 10, 9), printed="81606",
         items=[("PM74 spare parts: emergency buttons", None, 8, 6400),
                ("Forwarding rubber wheels", None, 2, 4500),
                ("Carbon vanes 130x45x5mm", None, 7, 1450)],
         notes="An earlier copy lists the 3rd line as lifting sucker nozzles 66.028.009 at the same price."),
    dict(no=970, customer=ELITE, date=D(2026, 10, 9), printed="19140",
         items=[("SM74 forwarding sucker", None, 2, 8250)]),
    dict(no=871, customer="PRESS MASTERS LTD", date=D(2026, 10, 7), printed="25839",
         items=[("Oil filter", "00.581.0246", 1, 8250),
                ("SM74 lifting sucker", None, 2, 8250)], discount=10,
         notes=REVIEW + "the oil filter shows a unit price of 8,750.00 but a line total of 8,250.00; the "
                        "printed totals use 8,250.00, so that is what is recorded."),
    dict(no=879, customer="PRINTING SERVICES LTD", date=D(2026, 10, 12), printed="33060",
         items=[("Shear key for web machine", None, 5, 5700)]),
    dict(no=880, customer=SP, date=D(2026, 10, 12), printed="20300",
         items=[("Self adhesive water trough backing 5mm x 1m x 5m (metres)", None, 5, 3500)]),
    dict(no=881, customer=SP, date=D(2026, 10, 13), printed="60900",
         items=[("Self adhesive water trough backing 5mm x 1m x 5m (metres)", None, 15, 3500)]),
    dict(no=882, customer=DOT, date=D(2026, 10, 13), printed="64960",
         items=[("Circumferential register motor repairs", None, 2, 28000)]),
    dict(no=883, customer=CE, date=D(2026, 10, 14), printed="394110",
         items=[("CD102 gripper holder", "C3.011.128F", 10, 28500),
                ("CD102 grippers", "C4.313.108", 15, 3650)]),
    dict(no=883, customer=CE, date=D(2026, 10, 14), printed="112752",
         items=[("Damper journal", "71.030.228", 2, 18750),
                ("Gear shaft head", "71.030.206", 2, 9850),
                ("Pan roller gear shaft", "71.030.210F", 2, 25400)], discount=10),
    dict(no=884, customer=RP, date=D(2026, 10, 14), printed="146160",
         items=[("September 2026 vacuum pump servicing, mechanical works (2/09 4 hrs, 3/09 7.5 hrs, 4/09 7 hrs) (hrs)",
                 None, "18.5", 2000),
                ("Feeder air compressor service (mechanical)", None, 1, 20000),
                ("Electrical works (31/08 4 hrs, 2/09 1.5 + 4 hrs, 4/09 7 hrs, 5/09 2 hrs) (hrs)", None, "18.5", 2000),
                ("Soft start module repairs", None, 1, 10000),
                ("Feeder air compressor service (electrical)", None, 1, 22000)]),
    dict(no=885, customer=ML, date=D(2026, 10, 14), printed="22678",
         items=[("PM74 diagonal register motor", "M4.112.1311", 1, 19550)]),
    dict(no=886, customer=ELITE, date=D(2026, 10, 19), printed="113158",
         items=[("SM74 blanket spanners 17mm", None, 1, 9600),
                ("SM74 stop cpl", "M2.015.428S", 3, 7650),
                ("SM74 pull rule (pairs)", "M2.072.221", 2, 11250),
                ("SM74 front gauge paper sheets", "M2.033.571", 10, 4250)]),
    dict(no=899, customer="RAMCO PRINTING WORKS", date=D(2026, 10, 21), printed="17400",
         items=[("Rubber suckers 32x13x1.2", None, 50, 100),
                ("Rubber suckers 38x13x1.0", None, 50, 100),
                ("Rubber suckers 38x13x0.8", None, 50, 100)]),
    dict(no=890, customer="SILVER RESOLUTION SERVICES", date=D(2026, 10, 21), printed="30740",
         items=[("SM74 feeder suction belt", "M3.020.014", 1, 26500)]),
    dict(no=895, customer=RP, date=D(2026, 10, 22), printed="44080",
         items=[("Control valves", "M2.184.1111", 4, 9500)],
         notes="Revised quote (earlier copies: 4 @ 9,825.00 = 45,588.00 no. 893; and 2 pcs = 22,794.00 no. 891)."),
    dict(no=890, customer=ML, date=D(2026, 10, 23), printed="162400",
         items=[("Relocation of MOZ-P: mechanical works", None, 1, 105000),
                ("Relocation of MOZ-P: electrical works", None, 1, 35000)]),
    dict(no=895, customer=RP, date=D(2026, 10, 27), printed="14616",
         items=[("XL105 feeder sucker nozzles", None, 4, 3500)], discount=10,
         notes="Final version with 10% discount (the 24/10 copy was 16,240.00 incl. VAT)."),
    dict(no=891, customer=IP, date=D(2026, 10, 27), printed="175444.2",
         items=[("Control valves", "M2.184.1111/05", 7, 12400),
                ("Pile limit switch, delivery", None, 1, 7500),
                ("SM74 cam follower", "00.550.1471", 4, 11250),
                ("Carbon vanes 130x45x5mm (1 set = 6 pcs)", None, 1, 28750)], discount=10,
         notes="Revised version (the 24/10 copy was 177,538.00 incl. VAT)."),
    dict(no=914, customer=CE, date=D(2026, 10, 27), printed="34846.4",
         items=[("Intermediate gears 71.030.234 and pin 71.030.235 (sets)", None, 2, 15020)]),
    dict(no=897, customer=ML, date=D(2026, 10, 26), printed="12180",
         items=[("XL105 overtime hours as per attached service report 0861 (hrs)", None, "3.5", 3000)]),
    dict(no=919, customer=SP, date=D(2026, 10, 30), printed="172550",
         items=[("SM52 EAM004 circuit board, original second-hand", "00.785.0130", 1, 148750)],
         notes="An earlier copy with the same number quoted a new original board at 175,000.00 + VAT (203,000.00)."),
    dict(no=980, customer="JF&I PACKAGING LIMITED", date=D(2026, 10, 30), printed="110000", vat=False,
         items=[("CD74 blanket wash-up cloth 762mm x 13m long x 19mm core diameter (rolls)", None, 50, 2200)],
         notes="Delivery period 14 days from date of order. "
               + REVIEW + "no VAT line appears on this sheet (total = sub-total), so none was added."),
    # ---- November 2026 ----------------------------------------------------
    dict(no=947, customer=ML, date=D(2026, 11, 30), printed="122124.8",
         items=[("XL105 printing pressure motor", "F2.105.1231", 1, 105280)],
         notes=REVIEW + "revised version of PI-000944 (same motor, 115,280.00 → 105,280.00). Both are on "
                        "file; the revised one is likely the valid quote."),
]


def _D(v) -> Decimal:
    return Decimal(str(v))


def _figures(spec):
    """(items, subtotal, discount_pct, discount_kes, tax_kes, total_kes) in cents."""
    items, subtotal = [], 0
    for desc, pn, qty, price in spec["items"]:
        qty_d = _D(qty)
        cents = int((_D(price) * 100).to_integral_value())
        line = _money(qty_d * Decimal(cents))
        subtotal += line
        items.append((desc, pn, qty_d, cents, line))
    if "discount_kes" in spec:  # discount printed as an exact amount
        pct = _D(spec["discount_pct"])
        d_kes = int((_D(spec["discount_kes"]) * 100).to_integral_value())
        taxable = subtotal - d_kes
        tax = _money(Decimal(taxable) * Decimal("0.16"))
        return items, subtotal, pct, d_kes, tax, taxable + tax
    if spec.get("vat") is False:
        return items, subtotal, Decimal(0), 0, 0, subtotal
    pct = _D(spec.get("discount", 0))
    d_kes, tax, total = _compute_totals(subtotal, pct)
    return items, subtotal, pct, d_kes, tax, total


def verify() -> None:
    """Fail loudly if any recomputed total differs from the printed one."""
    bad = []
    for spec in INVOICES:
        total = _figures(spec)[5]
        printed = int((_D(spec["printed"]) * 100).to_integral_value())
        if total != printed:
            bad.append(f"no.{spec['no']} {spec['customer']} {spec['date']}: computed {total / 100:,.2f}, "
                       f"printed {printed / 100:,.2f}")
    if bad:
        raise ValueError("Import aborted, totals do not match the documents:\n  " + "\n  ".join(bad))


def _unique_number(no: int, taken: set) -> str:
    base = f"PI-{no:06d}"
    if base not in taken:
        taken.add(base)
        return base
    for suffix in "BCDEFGHIJKLMNOPQRSTUVWXYZ":
        cand = f"{base}-{suffix}"
        if cand not in taken:
            taken.add(cand)
            return cand
    raise ValueError(f"no free suffix for {base}")


async def import_proformas_2026_full() -> int:
    """Returns how many invoices were created (0 if already done)."""
    verify()
    async with AsyncSessionLocal() as db:
        await db.execute(text(
            "CREATE TABLE IF NOT EXISTS data_imports ("
            "name VARCHAR(100) PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now())"))
        if (await db.execute(text("SELECT 1 FROM data_imports WHERE name = :n"), {"n": IMPORT_NAME})).first():
            await db.rollback()
            return 0

        user = None
        for role in (UserRole.SECRETARY, UserRole.SUPER_ADMIN, UserRole.DIRECTOR):
            user = (await db.execute(select(User).where(User.role == role).order_by(User.created_at).limit(1))).scalar_one_or_none()
            if user:
                break
        if not user:
            await db.rollback()
            return 0  # empty database — try again next start
        branch = (await db.execute(select(Branch).where(Branch.is_active == True).order_by(Branch.created_at).limit(1))).scalar_one_or_none()
        branch_id = branch.id if branch else None

        rows = (await db.execute(select(
            ProformaInvoice.pi_number, ProformaInvoice.customer_name,
            ProformaInvoice.invoice_date, ProformaInvoice.total_kes))).all()
        taken = {r[0] for r in rows}
        seen = {(r[1], r[2], r[3]) for r in rows}

        created = 0
        for spec in sorted(INVOICES, key=lambda s: s["date"]):
            items, subtotal, pct, d_kes, tax, total = _figures(spec)
            if (spec["customer"], spec["date"], total) in seen:
                continue  # already on file (e.g. entered by hand)
            number = _unique_number(spec["no"], taken)
            db.add(ProformaInvoice(
                id=str(uuid.uuid4()), pi_number=number, customer_name=spec["customer"], branch_id=branch_id,
                status=spec.get("status", ProformaStatus.SENT), notes=spec.get("notes"),
                invoice_date=spec["date"], created_at=_at(spec["date"], 6),
                subtotal_kes=subtotal, discount_pct=pct, discount_kes=d_kes, tax_kes=tax, total_kes=total,
                created_by_id=user.id,
                items=[ProformaInvoiceItem(
                    id=str(uuid.uuid4()), product_id=None, description=desc, part_number=pn,
                    kind=infer_line_kind(desc),
                    quantity=qty, unit_price_kes=cents, line_total_kes=line, created_at=_at(spec["date"], 6),
                ) for desc, pn, qty, cents, line in items],
            ))
            created += 1

        await db.execute(text("INSERT INTO data_imports (name) VALUES (:n)"), {"n": IMPORT_NAME})
        await db.commit()
        return created


if __name__ == "__main__":
    import app.main  # noqa: F401  — registers every model so relationships resolve when run standalone
    verify()
    print(f"All {len(INVOICES)} invoice totals match the source documents.")
    print(f"Created {asyncio.run(import_proformas_2026_full())} invoices.")
