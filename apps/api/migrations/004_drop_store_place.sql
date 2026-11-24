-- A store's place was always the same as its area (the old system's customer list has only
-- District and Place, and Place was imported as the area), so place is dropped and the area is used.
-- No data is lost: every non-blank place equals the store's area name.

ALTER TABLE invoice RENAME COLUMN store_place TO store_area;
UPDATE invoice v SET store_area = a.name
  FROM store s JOIN area a ON a.id = s.area_id
 WHERE s.id = v.store_id AND v.store_area = '';

ALTER TABLE store DROP COLUMN place;
