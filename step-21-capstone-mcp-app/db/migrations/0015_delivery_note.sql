-- 0015: a delivery note on each order (Step 16).
--
-- Free text a person typed ("deliver after 5 pm, gate 2"), which makes it the
-- first place in our sales data where outsider-influenced text reaches the
-- model. The database keeps the same shape rule as the tool (src/untrusted.ts),
-- so a note written any other way (a script, a later tool) can't smuggle in
-- line breaks, control characters or markup either.
--
-- ADDITIVE ONLY: a new nullable column. Steps 07 to 15 share this database,
-- never read the column, and insert orders without it (NULL), which still works.
ALTER TABLE orders
  ADD COLUMN delivery_note text
  CHECK (
    delivery_note IS NULL OR (
      char_length(delivery_note) BETWEEN 1 AND 280
      -- no control characters, no < or >, no zero-width or direction-changing characters
      AND delivery_note !~ '[[:cntrl:]<>​-‏‪-‮⁠-⁤﻿]'
    )
  );

COMMENT ON COLUMN orders.delivery_note IS 'Free text from a person: shown to the model only fenced as data (src/untrusted.ts).';
