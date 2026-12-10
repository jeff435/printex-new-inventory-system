-- Corrections to columns R, S and T after re-reading the register pages close up.
-- Every statement only acts while the old (mis-read) value is still there, so a
-- figure you have since changed by hand is never overwritten.

UPDATE products SET name='Pulley Belt for SM102 (1425 x 25)', short_description=replace(short_description,'Pulley Belt for SM102','Pulley Belt for SM102 (1425 x 25)') WHERE sku='PTX-R002' AND name='Pulley Belt for SM102';
UPDATE products SET name='CD74 V-Belt 13PL 2070 XL75', short_description=replace(short_description,'CD74 V-Belt 13PH 2070 XL75','CD74 V-Belt 13PL 2070 XL75') WHERE sku='PTX-R006' AND name='CD74 V-Belt 13PH 2070 XL75';
UPDATE products SET name='Weko T6/T77 Spray Unit Drive Band', short_description=replace(short_description,'Hoko T6/T77 Spray Unit Drive Band','Weko T6/T77 Spray Unit Drive Band') WHERE sku='PTX-R009' AND name='Hoko T6/T77 Spray Unit Drive Band';
UPDATE products SET name='Timing Belt 4515-1000', short_description=replace(short_description,'Timing Belt 451S-1000','Timing Belt 4515-1000') WHERE sku='PTX-R011' AND name='Timing Belt 451S-1000';
UPDATE products SET name='V-Ribbed Belt 19PL2197', short_description=replace(short_description,'V-Ribbed Belt 19PL2193','V-Ribbed Belt 19PL2197') WHERE sku='PTX-R013' AND name='V-Ribbed Belt 19PL2193';
UPDATE products SET name='Main Motor Toothed Belt PL-4622 (4622 x 57mm)', short_description=replace(short_description,'Main Motor Toothed Belt PL-4622 (462 x 32mm)','Main Motor Toothed Belt PL-4622 (4622 x 57mm)') WHERE sku='PTX-R014' AND name='Main Motor Toothed Belt PL-4622 (462 x 32mm)';
UPDATE products SET name='Toothed Belt T5-340 0425', short_description=replace(short_description,'Toothed Belt TS-340 0495','Toothed Belt T5-340 0425') WHERE sku='PTX-R016' AND name='Toothed Belt TS-340 0495';
UPDATE products SET name='Toothed Belt S5-390', short_description=replace(short_description,'Toothed Belt SS-390','Toothed Belt S5-390') WHERE sku='PTX-R017' AND name='Toothed Belt SS-390';
UPDATE products SET name='Toothed Belt S5-390-25', short_description=replace(short_description,'Toothed Belt SS-390-25','Toothed Belt S5-390-25') WHERE sku='PTX-R018' AND name='Toothed Belt SS-390-25';
UPDATE products SET name='Toothed Belt S5-340-682', short_description=replace(short_description,'Toothed Belt SS-340-682','Toothed Belt S5-340-682') WHERE sku='PTX-R019' AND name='Toothed Belt SS-340-682';
UPDATE products SET name='Timing Toothed Belt S5M 440 CD102', short_description=replace(short_description,'Timing Toothed Belt SSM 440 CD102','Timing Toothed Belt S5M 440 CD102') WHERE sku='PTX-R020' AND name='Timing Toothed Belt SSM 440 CD102';
UPDATE products SET name='Delivery Timing Belt CD102 T5-720', short_description=replace(short_description,'Delivery Timing Belt CD102 TS-720','Delivery Timing Belt CD102 T5-720') WHERE sku='PTX-R027' AND name='Delivery Timing Belt CD102 TS-720';
UPDATE products SET name='SM74 Feeder Transport Belt 1330 x 54 x 0.9', short_description=replace(short_description,'SM74 Feeder Transport Belt 1330 x 544 x 0.9','SM74 Feeder Transport Belt 1330 x 54 x 0.9') WHERE sku='PTX-S006' AND name='SM74 Feeder Transport Belt 1330 x 544 x 0.9';
UPDATE products SET name='Transport Belt 35 x 3800 x 1.5mm', short_description=replace(short_description,'Transport Belt 35 x 3850 x 1.5mm','Transport Belt 35 x 3800 x 1.5mm') WHERE sku='PTX-S007' AND name='Transport Belt 35 x 3850 x 1.5mm';
UPDATE products SET name='Transport Belt 50 x 2750 x 1.2mm', short_description=replace(short_description,'Transport Belt 50 x 2350 x 1.2mm','Transport Belt 50 x 2750 x 1.2mm') WHERE sku='PTX-S008' AND name='Transport Belt 50 x 2350 x 1.2mm';
UPDATE products SET name='Feeder Suction Tapes 245 x 20 (grey/white)', short_description=replace(short_description,'Feeder Suction Tapes 245 x 20 (grey/white/yellow)','Feeder Suction Tapes 245 x 20 (grey/white)') WHERE sku='PTX-S011' AND name='Feeder Suction Tapes 245 x 20 (grey/white/yellow)';
UPDATE products SET name='Feeder Suction Tapes 240 x 20 (yellow)', short_description=replace(short_description,'Feeder Suction Tapes 240 x 20','Feeder Suction Tapes 240 x 20 (yellow)') WHERE sku='PTX-S012' AND name='Feeder Suction Tapes 240 x 20';
UPDATE products SET name='Wash-up Blade SM52 605mm', short_description=replace(short_description,'Wash-up Blade SM52 685mm','Wash-up Blade SM52 605mm') WHERE sku='PTX-T009' AND name='Wash-up Blade SM52 685mm';
UPDATE products SET part_number='66.020.080/F', short_description=replace(short_description,'66.020.0801F','66.020.080/F') WHERE sku='PTX-R002' AND part_number='66.020.0801F';
UPDATE products SET part_number='250DXL037', short_description=replace(short_description,'250 8x L037','250DXL037') WHERE sku='PTX-R024' AND part_number='250 8x L037';
UPDATE products SET part_number='FH.1107871/05', short_description=replace(short_description,'FH.1107831/05','FH.1107871/05') WHERE sku='PTX-R025' AND part_number='FH.1107831/05';
UPDATE products SET price_kes=3200000 WHERE sku='PTX-R006' AND price_kes=3900000;
UPDATE products SET price_kes=1870000 WHERE sku='PTX-R028' AND price_kes=1875000;
UPDATE products SET register_note=NULL WHERE sku='PTX-R002' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-R004' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-R006' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-N081' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T001' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T002' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T003' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T004' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T005' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T006' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T007' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T008' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T009' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note=NULL WHERE sku='PTX-T010' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM NULL;
UPDATE products SET register_note='CHECK: size 710 x 9.4' WHERE sku='PTX-R024' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'CHECK: size 710 x 9.4';
UPDATE products SET register_note='CHECK: number F3.020.352 or F3.040.352 (overwritten in the register)' WHERE sku='PTX-R015' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'CHECK: number F3.020.352 or F3.040.352 (overwritten in the register)';
UPDATE products SET register_note='CHECK: selling price 95,000 or 95,600' WHERE sku='PTX-R023' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'CHECK: selling price 95,000 or 95,600';
UPDATE products SET register_note='May be the same belt as the older entry ''Stahl folder toothed belt FH.110.7871'' - please check' WHERE sku='PTX-R025' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'May be the same belt as the older entry ''Stahl folder toothed belt FH.110.7871'' - please check';
UPDATE products SET register_note='CHECK: length 2750 or 2350' WHERE sku='PTX-S008' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'CHECK: length 2750 or 2350';
UPDATE products SET register_note='A pencil figure 13,750 is written above the selling price 19,500 - confirm which applies' WHERE sku='PTX-N043' AND (register_note LIKE 'CHECK:%' OR register_note LIKE 'Selling price overwritten%' OR register_note IS NULL OR register_note='') AND register_note IS DISTINCT FROM 'A pencil figure 13,750 is written above the selling price 19,500 - confirm which applies';

-- PTX-R030: the register says 8, not 5. Only if nobody has touched its stock since.
WITH target AS (
    SELECT i.id, i.product_id, i.branch_id FROM inventory_items i JOIN products p ON p.id = i.product_id
     WHERE p.sku = 'PTX-R030' AND i.quantity_on_hand = 5
       AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id
                        AND coalesce(m.reference, '') <> 'Stock register Dec 2026 (J-T)')
), fixed AS (
    UPDATE inventory_items i SET quantity_on_hand = 8,
           stock_status = (CASE WHEN 8 - i.quantity_reserved <= 0 THEN 'OUT_OF_STOCK'
                                WHEN 8 - i.quantity_reserved <= i.reorder_point THEN 'LOW_STOCK'
                                ELSE 'IN_STOCK' END)::stockstatus
      FROM target t WHERE i.id = t.id RETURNING t.product_id, t.branch_id
)
INSERT INTO stock_movements (id, product_id, branch_id, quantity_delta, quantity_after, reason, reference, note)
SELECT gen_random_uuid(), product_id, branch_id, 3, 8, 'STOCK_TAKE', 'Register correction R/S/T',
       'Count re-read from the register page' FROM fixed;
