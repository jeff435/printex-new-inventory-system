-- One-time load of the statements of account as at 18 December 2026 (Carton Experts, Elite Offset, Ipress, Modernlitho, Ramco, Smart Printers, Regal Press).
-- Migrations re-run on every start, so this is guarded by a marker row and only ever applies once.
-- 1) Proforma invoices that were owed (SENT / ACCEPTED) go back to DRAFT, so the Debts page drops the old data. Nothing is deleted.
-- 2) The 64 statement invoices are added as SENT (KES 4,113,217.60 in total) and show on the Debts page. No stock is touched.
-- 3) If the final check fails, everything in this block is rolled back, a warning is logged and the app still starts (it tries again next start).
CREATE TABLE IF NOT EXISTS one_time_loads (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
DO $mig$
DECLARE n int; s bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM one_time_loads WHERE name = 'statements_2026-12-18') THEN RETURN; END IF;
  BEGIN
    UPDATE proforma_invoices SET status = 'DRAFT'
     WHERE status IN ('SENT', 'ACCEPTED')
       AND COALESCE(notes, '') NOT LIKE 'Statement of account as at 18 December 2026%';
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1505', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1505', DATE '2026-10-19', 9720000, 0, 0, 1555200, 11275200, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1505'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1505 (statement balance)', 'PART', 1, 9720000, 9720000 FROM proforma_invoices p
     WHERE p.pi_number = '1505' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1505' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1506', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1506', DATE '2026-10-19', 8600000, 0, 0, 1376000, 9976000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1506'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1506 (statement balance)', 'PART', 1, 8600000, 8600000 FROM proforma_invoices p
     WHERE p.pi_number = '1506' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1506' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1508', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1508', DATE '2026-10-26', 2775000, 0, 0, 444000, 3219000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1508'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1508 (statement balance)', 'PART', 1, 2775000, 2775000 FROM proforma_invoices p
     WHERE p.pi_number = '1508' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1508' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1513', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1513', DATE '2026-10-27', 3004000, 0, 0, 480640, 3484640, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1513'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1513 (statement balance)', 'PART', 1, 3004000, 3004000 FROM proforma_invoices p
     WHERE p.pi_number = '1513' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1513' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1524', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1524', DATE '2026-11-07', 3545000, 0, 0, 567200, 4112200, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1524'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1524 (statement balance)', 'PART', 1, 3545000, 3545000 FROM proforma_invoices p
     WHERE p.pi_number = '1524' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1524' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1525', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1525', DATE '2026-11-10', 17416000, 0, 0, 2786560, 20202560, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1525'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1525 (statement balance)', 'PART', 1, 17416000, 17416000 FROM proforma_invoices p
     WHERE p.pi_number = '1525' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1525' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1533', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1533', DATE '2026-11-13', 3555000, 0, 0, 568800, 4123800, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1533'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1533 (statement balance)', 'PART', 1, 3555000, 3555000 FROM proforma_invoices p
     WHERE p.pi_number = '1533' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1533' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1538', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1538', DATE '2026-11-17', 1028000, 0, 0, 164480, 1192480, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1538'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1538 (statement balance)', 'PART', 1, 1028000, 1028000 FROM proforma_invoices p
     WHERE p.pi_number = '1538' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1538' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1540', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1540', DATE '2026-11-18', 730000, 0, 0, 116800, 846800, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1540'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1540 (statement balance)', 'PART', 1, 730000, 730000 FROM proforma_invoices p
     WHERE p.pi_number = '1540' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1540' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1542', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1542', DATE '2026-11-23', 15875000, 0, 0, 2540000, 18415000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1542'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1542 (statement balance)', 'PART', 1, 15875000, 15875000 FROM proforma_invoices p
     WHERE p.pi_number = '1542' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1542' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1545', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1545', DATE '2026-11-25', 2450000, 0, 0, 392000, 2842000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1545'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1545 (statement balance)', 'PART', 1, 2450000, 2450000 FROM proforma_invoices p
     WHERE p.pi_number = '1545' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1545' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1573', 'Carton Experts Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1573', DATE '2026-12-16', 2550000, 0, 0, 408000, 2958000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1573'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1573 (statement balance)', 'PART', 1, 2550000, 2550000 FROM proforma_invoices p
     WHERE p.pi_number = '1573' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1573' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1544', 'Elite Offset', 'SENT', 'Statement of account as at 18 December 2026, invoice 1544', DATE '2026-11-25', 2900000, 0, 0, 464000, 3364000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1544'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1544 (statement balance)', 'PART', 1, 2900000, 2900000 FROM proforma_invoices p
     WHERE p.pi_number = '1544' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1544' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1575', 'Elite Offset', 'SENT', 'Statement of account as at 18 December 2026, invoice 1575', DATE '2026-12-17', 4800000, 0, 0, 768000, 5568000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1575'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1575 (statement balance)', 'PART', 1, 4800000, 4800000 FROM proforma_invoices p
     WHERE p.pi_number = '1575' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1575' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1431', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1431, Mechanical/Electrical', DATE '2026-08-07', 34365293, 0, 0, 5498447, 39863740, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1431'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1431 (statement balance)', 'PART', 1, 34365293, 34365293 FROM proforma_invoices p
     WHERE p.pi_number = '1431' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1431, Mechanical/Electrical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1456', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1456, Mechanical', DATE '2026-09-01', 5056000, 0, 0, 808960, 5864960, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1456'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1456 (statement balance)', 'PART', 1, 5056000, 5056000 FROM proforma_invoices p
     WHERE p.pi_number = '1456' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1456, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1465', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1465, Mechanical/Electrical', DATE '2026-09-10', 8487500, 0, 0, 1358000, 9845500, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1465'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1465 (statement balance)', 'PART', 1, 8487500, 8487500 FROM proforma_invoices p
     WHERE p.pi_number = '1465' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1465, Mechanical/Electrical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1474', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1474, Mechanical', DATE '2026-09-23', 3037500, 0, 0, 486000, 3523500, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1474'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1474 (statement balance)', 'PART', 1, 3037500, 3037500 FROM proforma_invoices p
     WHERE p.pi_number = '1474' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1474, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1485', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1485, Mechanical', DATE '2026-10-08', 5250000, 0, 0, 840000, 6090000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1485'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1485 (statement balance)', 'PART', 1, 5250000, 5250000 FROM proforma_invoices p
     WHERE p.pi_number = '1485' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1485, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1518', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1518, Mechanical', DATE '2026-11-03', 9275000, 0, 0, 1484000, 10759000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1518'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1518 (statement balance)', 'PART', 1, 9275000, 9275000 FROM proforma_invoices p
     WHERE p.pi_number = '1518' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1518, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1522', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1522, Mechanical', DATE '2026-11-06', 6320000, 0, 0, 1011200, 7331200, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1522'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1522 (statement balance)', 'PART', 1, 6320000, 6320000 FROM proforma_invoices p
     WHERE p.pi_number = '1522' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1522, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1523', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1523, Mechanical', DATE '2026-11-06', 11776500, 0, 0, 1884240, 13660740, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1523'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1523 (statement balance)', 'PART', 1, 11776500, 11776500 FROM proforma_invoices p
     WHERE p.pi_number = '1523' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1523, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1530', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1530, Mechanical', DATE '2026-11-12', 3348000, 0, 0, 535680, 3883680, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1530'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1530 (statement balance)', 'PART', 1, 3348000, 3348000 FROM proforma_invoices p
     WHERE p.pi_number = '1530' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1530, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1539', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1539, Mechanical', DATE '2026-11-18', 1750000, 0, 0, 280000, 2030000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1539'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1539 (statement balance)', 'PART', 1, 1750000, 1750000 FROM proforma_invoices p
     WHERE p.pi_number = '1539' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1539, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1541', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1541, Mechanical', DATE '2026-11-19', 2965000, 0, 0, 474400, 3439400, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1541'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1541 (statement balance)', 'PART', 1, 2965000, 2965000 FROM proforma_invoices p
     WHERE p.pi_number = '1541' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1541, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1550', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1550, Mechanical', DATE '2026-11-27', 4250000, 0, 0, 680000, 4930000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1550'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1550 (statement balance)', 'PART', 1, 4250000, 4250000 FROM proforma_invoices p
     WHERE p.pi_number = '1550' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1550, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1554', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1554, Mechanical', DATE '2026-12-02', 2800000, 0, 0, 448000, 3248000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1554'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1554 (statement balance)', 'PART', 1, 2800000, 2800000 FROM proforma_invoices p
     WHERE p.pi_number = '1554' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1554, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1555', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1555, Mechanical', DATE '2026-12-02', 1470000, 0, 0, 235200, 1705200, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1555'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1555 (statement balance)', 'PART', 1, 1470000, 1470000 FROM proforma_invoices p
     WHERE p.pi_number = '1555' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1555, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1560', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1560, Mechanical', DATE '2026-12-04', 977500, 0, 0, 156400, 1133900, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1560'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1560 (statement balance)', 'PART', 1, 977500, 977500 FROM proforma_invoices p
     WHERE p.pi_number = '1560' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1560, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1567', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1567, Mechanical', DATE '2026-12-11', 3285000, 0, 0, 525600, 3810600, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1567'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1567 (statement balance)', 'PART', 1, 3285000, 3285000 FROM proforma_invoices p
     WHERE p.pi_number = '1567' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1567, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1570', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1570, Mechanical', DATE '2026-12-15', 500000, 0, 0, 80000, 580000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1570'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1570 (statement balance)', 'PART', 1, 500000, 500000 FROM proforma_invoices p
     WHERE p.pi_number = '1570' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1570, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1571', 'Ipress Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1571, Mechanical', DATE '2026-12-15', 7535000, 0, 0, 1205600, 8740600, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1571'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1571 (statement balance)', 'PART', 1, 7535000, 7535000 FROM proforma_invoices p
     WHERE p.pi_number = '1571' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1571, Mechanical' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1558', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1558', DATE '2026-12-07', 1302000, 0, 0, 208320, 1510320, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1558'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1558 (statement balance)', 'PART', 1, 1302000, 1302000 FROM proforma_invoices p
     WHERE p.pi_number = '1558' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1558' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1564', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1564', DATE '2026-12-10', 3000000, 0, 0, 480000, 3480000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1564'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1564 (statement balance)', 'PART', 1, 3000000, 3000000 FROM proforma_invoices p
     WHERE p.pi_number = '1564' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1564' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1566', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1566', DATE '2026-12-11', 10528000, 0, 0, 1684480, 12212480, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1566'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1566 (statement balance)', 'PART', 1, 10528000, 10528000 FROM proforma_invoices p
     WHERE p.pi_number = '1566' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1566' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1568', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1568', DATE '2026-12-11', 19875000, 0, 0, 3180000, 23055000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1568'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1568 (statement balance)', 'PART', 1, 19875000, 19875000 FROM proforma_invoices p
     WHERE p.pi_number = '1568' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1568' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1577', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1577', DATE '2026-12-18', 27000000, 0, 0, 4320000, 31320000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1577'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1577 (statement balance)', 'PART', 1, 27000000, 27000000 FROM proforma_invoices p
     WHERE p.pi_number = '1577' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1577' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1578', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1578', DATE '2026-12-18', 1500000, 0, 0, 240000, 1740000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1578'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1578 (statement balance)', 'PART', 1, 1500000, 1500000 FROM proforma_invoices p
     WHERE p.pi_number = '1578' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1578' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '159', 'Modernlitho Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 159', DATE '2026-12-18', 4700000, 0, 0, 752000, 5452000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('159'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 159 (statement balance)', 'PART', 1, 4700000, 4700000 FROM proforma_invoices p
     WHERE p.pi_number = '159' AND p.notes = 'Statement of account as at 18 December 2026, invoice 159' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1263', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1263, LPO 103471', DATE '2026-06-03', 830000, 0, 0, 132800, 962800, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1263'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1263 (statement balance)', 'PART', 1, 830000, 830000 FROM proforma_invoices p
     WHERE p.pi_number = '1263' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1263, LPO 103471' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1268', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1268, LPO 103534', DATE '2026-06-08', 857000, 0, 0, 137120, 994120, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1268'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1268 (statement balance)', 'PART', 1, 857000, 857000 FROM proforma_invoices p
     WHERE p.pi_number = '1268' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1268, LPO 103534' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1280', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1280, LPO 103700', DATE '2026-06-22', 5827500, 0, 0, 932400, 6759900, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1280'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1280 (statement balance)', 'PART', 1, 5827500, 5827500 FROM proforma_invoices p
     WHERE p.pi_number = '1280' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1280, LPO 103700' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1285', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1285, LPO 103787', DATE '2026-06-24', 1080000, 0, 0, 172800, 1252800, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1285'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1285 (statement balance)', 'PART', 1, 1080000, 1080000 FROM proforma_invoices p
     WHERE p.pi_number = '1285' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1285, LPO 103787' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1286', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1286, LPO 103787', DATE '2026-06-24', 360000, 0, 0, 57600, 417600, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1286'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1286 (statement balance)', 'PART', 1, 360000, 360000 FROM proforma_invoices p
     WHERE p.pi_number = '1286' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1286, LPO 103787' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1297', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1297, LPO 103944', DATE '2026-07-06', 750000, 0, 0, 120000, 870000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1297'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1297 (statement balance)', 'PART', 1, 750000, 750000 FROM proforma_invoices p
     WHERE p.pi_number = '1297' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1297, LPO 103944' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1408', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1408, LPO 103961', DATE '2026-07-16', 3355000, 0, 0, 536800, 3891800, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1408'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1408 (statement balance)', 'PART', 1, 3355000, 3355000 FROM proforma_invoices p
     WHERE p.pi_number = '1408' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1408, LPO 103961' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1421', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1421, LPO 104752', DATE '2026-07-25', 1500000, 0, 0, 240000, 1740000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1421'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1421 (statement balance)', 'PART', 1, 1500000, 1500000 FROM proforma_invoices p
     WHERE p.pi_number = '1421' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1421, LPO 104752' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1466', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1466, LPO 104730', DATE '2026-09-12', 5012931, 0, 0, 802069, 5815000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1466'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1466 (statement balance)', 'PART', 1, 5012931, 5012931 FROM proforma_invoices p
     WHERE p.pi_number = '1466' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1466, LPO 104730' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1469', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1469, LPO 104748', DATE '2026-09-15', 1950000, 0, 0, 312000, 2262000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1469'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1469 (statement balance)', 'PART', 1, 1950000, 1950000 FROM proforma_invoices p
     WHERE p.pi_number = '1469' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1469, LPO 104748' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1471', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1471, LPO 104956', DATE '2026-09-21', 470000, 0, 0, 75200, 545200, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1471'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1471 (statement balance)', 'PART', 1, 470000, 470000 FROM proforma_invoices p
     WHERE p.pi_number = '1471' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1471, LPO 104956' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1481', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1481, LPO 104914', DATE '2026-09-29', 1100000, 0, 0, 176000, 1276000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1481'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1481 (statement balance)', 'PART', 1, 1100000, 1100000 FROM proforma_invoices p
     WHERE p.pi_number = '1481' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1481, LPO 104914' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1520', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1520, LPO 105479', DATE '2026-11-03', 590000, 0, 0, 94400, 684400, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1520'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1520 (statement balance)', 'PART', 1, 590000, 590000 FROM proforma_invoices p
     WHERE p.pi_number = '1520' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1520, LPO 105479' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1562', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1562, LPO 105943', DATE '2026-12-07', 1050000, 0, 0, 168000, 1218000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1562'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1562 (statement balance)', 'PART', 1, 1050000, 1050000 FROM proforma_invoices p
     WHERE p.pi_number = '1562' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1562, LPO 105943' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1574', 'Ramco Printing Works', 'SENT', 'Statement of account as at 18 December 2026, invoice 1574', DATE '2026-12-16', 960000, 0, 0, 153600, 1113600, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1574'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1574 (statement balance)', 'PART', 1, 960000, 960000 FROM proforma_invoices p
     WHERE p.pi_number = '1574' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1574' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1553', 'Smart Printers Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1553', DATE '2026-11-30', 9925000, 0, 0, 1588000, 11513000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1553'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1553 (statement balance)', 'PART', 1, 9925000, 9925000 FROM proforma_invoices p
     WHERE p.pi_number = '1553' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1553' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1559', 'Smart Printers Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1559', DATE '2026-12-07', 840000, 0, 0, 134400, 974400, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1559'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1559 (statement balance)', 'PART', 1, 840000, 840000 FROM proforma_invoices p
     WHERE p.pi_number = '1559' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1559' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1565', 'Smart Printers Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1565', DATE '2026-12-11', 1575000, 0, 0, 252000, 1827000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1565'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1565 (statement balance)', 'PART', 1, 1575000, 1575000 FROM proforma_invoices p
     WHERE p.pi_number = '1565' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1565' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1576', 'Smart Printers Ltd', 'SENT', 'Statement of account as at 18 December 2026, invoice 1576', DATE '2026-12-17', 21500000, 0, 0, 3440000, 24940000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1576'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1576 (statement balance)', 'PART', 1, 21500000, 21500000 FROM proforma_invoices p
     WHERE p.pi_number = '1576' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1576' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1526', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1526', DATE '2026-11-10', 500000, 0, 0, 80000, 580000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1526'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1526 (statement balance)', 'PART', 1, 500000, 500000 FROM proforma_invoices p
     WHERE p.pi_number = '1526' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1526' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1543', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1543', DATE '2026-11-24', 3818000, 0, 0, 610880, 4428880, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1543'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1543 (statement balance)', 'PART', 1, 3818000, 3818000 FROM proforma_invoices p
     WHERE p.pi_number = '1543' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1543' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1561', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1561', DATE '2026-12-04', 7300000, 0, 0, 1168000, 8468000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1561'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1561 (statement balance)', 'PART', 1, 7300000, 7300000 FROM proforma_invoices p
     WHERE p.pi_number = '1561' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1561' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1563', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1563', DATE '2026-12-08', 3000000, 0, 0, 480000, 3480000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1563'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1563 (statement balance)', 'PART', 1, 3000000, 3000000 FROM proforma_invoices p
     WHERE p.pi_number = '1563' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1563' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1569', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1569', DATE '2026-12-15', 10000000, 0, 0, 1600000, 11600000, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1569'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1569 (statement balance)', 'PART', 1, 10000000, 10000000 FROM proforma_invoices p
     WHERE p.pi_number = '1569' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1569' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    INSERT INTO proforma_invoices (id, pi_number, customer_name, status, notes, invoice_date, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes, created_by_id)
    SELECT gen_random_uuid(), '1572', 'Regal Press', 'SENT', 'Statement of account as at 18 December 2026, invoice 1572', DATE '2026-12-16', 11136000, 0, 0, 1781760, 12917760, (SELECT id FROM users WHERE lower(role::text) = 'super_admin' ORDER BY created_at LIMIT 1)
     WHERE NOT EXISTS (SELECT 1 FROM proforma_invoices WHERE upper(pi_number) = upper('1572'));
    INSERT INTO proforma_invoice_items (id, proforma_invoice_id, description, kind, quantity, unit_price_kes, line_total_kes)
    SELECT gen_random_uuid(), p.id, 'Invoice 1572 (statement balance)', 'PART', 1, 11136000, 11136000 FROM proforma_invoices p
     WHERE p.pi_number = '1572' AND p.notes = 'Statement of account as at 18 December 2026, invoice 1572' AND NOT EXISTS (SELECT 1 FROM proforma_invoice_items i WHERE i.proforma_invoice_id = p.id);
    SELECT count(*), COALESCE(sum(total_kes), 0) INTO n, s FROM proforma_invoices WHERE status = 'SENT' AND notes LIKE 'Statement of account as at 18 December 2026%';
    IF n <> 64 OR s <> 411321760 THEN RAISE EXCEPTION 'Expected 64 statement invoices totalling 411321760 cents, found % totalling %', n, s; END IF;
    INSERT INTO one_time_loads (name) VALUES ('statements_2026-12-18');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'statements_2026-12-18 not applied (rolled back): %', SQLERRM;
  END;
END $mig$;
