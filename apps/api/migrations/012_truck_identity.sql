-- Rule 11e: a delivery is identified by vehicle number + date — a truck never delivers twice on one day.
CREATE UNIQUE INDEX truck_vehicle_day ON truck (upper(vehicle_no), receipt_date);
