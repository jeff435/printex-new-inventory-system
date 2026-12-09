-- Categories follow the register sequence A, B, C ... (by sort_order, not by name).
--
-- Some categories carry their letter typed into the name, e.g.
-- "Suckers, Cups & Gears(Category C)". The letter is now worked out from the
-- category's place in the sequence instead, so:
--   1. the typed letter decides the place (A first ... G ...),
--   2. categories without one follow, in their existing order,
--   3. the "(Category X)" text is removed from the name (it would show twice),
--   4. every top-level category gets its own distinct place, so letters are stable.
-- Each step only runs when there is something to do, so re-running is a no-op.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM categories WHERE parent_id IS NULL
               AND name ~* '\(\s*Category\s+[A-Za-z]\s*\)') THEN
        UPDATE categories
        SET sort_order = CASE
            WHEN name ~* '\(\s*Category\s+[A-Za-z]\s*\)'
                THEN ascii(upper((regexp_match(name, '\(\s*Category\s+([A-Za-z])\s*\)', 'i'))[1])) - 65
            ELSE 1000 + COALESCE(sort_order, 0)
        END
        WHERE parent_id IS NULL;

        UPDATE categories
        SET name = btrim(regexp_replace(name, '\s*\(\s*Category\s+[A-Za-z]\s*\)\s*', '', 'gi'))
        WHERE name ~* '\(\s*Category\s+[A-Za-z]\s*\)';
    END IF;

    IF EXISTS (SELECT 1 FROM categories WHERE parent_id IS NULL AND is_active = TRUE AND sort_order >= 1000)
       OR EXISTS (SELECT 1 FROM categories WHERE parent_id IS NULL AND is_active = TRUE
                  GROUP BY sort_order HAVING count(*) > 1) THEN
        WITH ranked AS (
            SELECT id, ROW_NUMBER() OVER (ORDER BY sort_order, created_at, lower(name)) - 1 AS rn
            FROM categories
            WHERE parent_id IS NULL AND is_active = TRUE
        )
        UPDATE categories c SET sort_order = r.rn
        FROM ranked r
        WHERE c.id = r.id AND c.sort_order IS DISTINCT FROM r.rn;
    END IF;
END $$;
