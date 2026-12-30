-- A device marked as a kitchen screen keeps showing open tickets while it is locked (T-072).

ALTER TABLE devices ADD COLUMN kitchen_screen boolean NOT NULL DEFAULT false;
GRANT UPDATE (kitchen_screen) ON devices TO flicker_app;
