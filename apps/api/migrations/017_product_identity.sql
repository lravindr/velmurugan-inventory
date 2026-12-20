-- Rule 18a: a product is packaging + item name + unit + MRP. The same name with another packaging or unit is a
-- separate item, so a name is no longer unique on its own within a manufacturer. (New items are also checked
-- ignoring capitals when they are entered; a few old items differ only in capitals and are left as they are.)
ALTER TABLE item DROP CONSTRAINT item_manufacturer_id_name_key;
CREATE UNIQUE INDEX item_identity ON item (manufacturer_id, name, unit, content);
