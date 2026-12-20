-- Rule 18 (revised): an item has two units — its packaging (e.g. BOX) and the item pack inside it (e.g. 60 PAK) —
-- shown side by side everywhere. Invoice lines keep both as they were at invoicing.

ALTER TABLE invoice_line ADD COLUMN packaging text NOT NULL DEFAULT '';

-- Lines saved as "BOX (60 PAK)" are split into packaging "BOX" and pack "60 PAK".
UPDATE invoice_line
   SET packaging = substring(pack FROM '^(.*?) \((.*)\)$'),
       pack      = substring(pack FROM '^.*? \((.*)\)$')
 WHERE pack ~ '^.*? \(.*\)$';
