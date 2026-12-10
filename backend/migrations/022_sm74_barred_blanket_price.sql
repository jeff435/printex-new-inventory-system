-- SM 74 Barred Blanket 732 x 620 x 1.91 (PTX-Y009) was entered at KSh 51,820 / USD 81,
-- ten times the price-list figure for the same blanket. Correct it to KSh 5,820 / USD 21.
-- Each statement only acts on the old value, so a price you have set by hand is kept.
UPDATE products SET price_kes = 582000, needs_pricing = FALSE WHERE sku = 'PTX-Y009' AND price_kes = 5182000;
UPDATE products SET buying_price_usd = 2100 WHERE sku = 'PTX-Y009' AND buying_price_usd = 8100;
UPDATE products SET register_note = NULL WHERE sku = 'PTX-Y009' AND register_note LIKE 'Looks high next to the price list%';
