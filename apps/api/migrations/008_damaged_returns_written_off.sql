-- Rule 16/37 (revised): no inspection queue. The warehouse person receiving a return decides:
-- good boxes go back to stock; damaged/expired boxes (and boxes without a readable barcode) are
-- written off there and then. No Super Admin review. The old inspection_item rows stay as history.

ALTER TABLE return_receipt DROP CONSTRAINT return_receipt_condition_check;
ALTER TABLE return_receipt DROP CONSTRAINT return_receipt_check;
UPDATE return_receipt SET condition = 'DAMAGED' WHERE condition = 'INSPECTION';
ALTER TABLE return_receipt ADD CONSTRAINT return_receipt_condition_check CHECK (condition IN ('GOOD', 'DAMAGED'));
ALTER TABLE return_receipt ADD CONSTRAINT return_receipt_check CHECK (batch_id IS NOT NULL OR condition = 'DAMAGED');
