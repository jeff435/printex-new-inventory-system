-- Two part numbers that were malformed in the stock list and are confirmed by the
-- illustrated parts catalogue. Each fix applies only while the record still holds
-- the old value, so a number someone has already corrected by hand is left alone.
UPDATE products SET part_number = 'L2.006.029'  WHERE sku = 'PTX-C017' AND part_number = 'L2006.029';
UPDATE products SET part_number = '00.780.2321' WHERE sku = 'PTX-G002' AND part_number = '00.780.232';
