-- Column I corrections to the December 2026 stock register.
-- * Gripper Tip Screw (G2.011.1305) belongs in column I (the later J-T import had
--   filed it under P).
-- * Coupling Gear White sells for KSh 3,450 (it carried KSh 750).
-- Both statements only act on the old values, so a later manual edit is never overwritten.
UPDATE products
   SET register_column = 'I',
       category_id = (SELECT category_id FROM products WHERE sku = 'PTX-I024')
 WHERE sku = 'PTX-I025'
   AND register_column = 'P'
   AND EXISTS (SELECT 1 FROM products WHERE sku = 'PTX-I024' AND category_id IS NOT NULL);

UPDATE products
   SET price_kes = 345000, needs_pricing = FALSE
 WHERE sku = 'PTX-I029' AND price_kes = 75000;
