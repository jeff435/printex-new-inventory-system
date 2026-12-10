-- Plate Clamp Airbag Tube (PTX-B017, column B) is sold by the metre, not by the roll.
-- The register recorded it as "roll" with a selling price that belonged to a roll;
-- there is no KSh price for one metre yet. Buying price stays USD 6 per metre.
-- Guarded on unit = 'roll' so it runs once and never overwrites a later edit.
UPDATE products
   SET unit = 'metre',
       price_kes = 0,
       needs_pricing = TRUE,
       register_note = 'Sold per metre. Buying price USD 6 per metre. KSh selling price per metre still to be set (old register figure of KSh 4,950 was for the roll).'
 WHERE sku = 'PTX-B017' AND unit = 'roll';
